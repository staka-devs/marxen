import { useEffect, useMemo, useState } from "react";
import type { AiProviderConfig, ApiConnection, ApiConnectionId } from "../../../contracts/ai-contracts";
import type { LocalizedText } from "../../../contracts/localization";
import type { AiProfileStore, ApiConnectionGateway, ApiConnectionStore } from "../../../application/ports";
import { buildProviderConfig, defaultProviderConfig, describeInvokeError } from "../../../domain/ai-config";
import { buildProviderConfigFromConnection, defaultConnectionList, resolveProviderChange, type ApiConnectionList } from "../../../domain/ai-connections";
import { localizedFailure } from "../../../domain/localization";
import { mintConnectionId } from "../../ai/connection-id";
import type { ApiConnectionControls } from "../../ai/ApiConnections";
import type { NoticeKind } from "../../workspace/Notifications";
import { useI18n } from "../../i18n/I18nProvider";

/** Stores and notifier the connection state needs from the shell. */
interface ApiConnectionsOptions {
  aiProfileStore?: AiProfileStore;
  apiConnectionStore?: ApiConnectionStore;
  apiConnectionGateway?: ApiConnectionGateway;
  /** Surface a notice in the shell. */
  notify: (message: LocalizedText | null, kind?: NoticeKind) => void;
}

/**
 * Load the initial chat provider, preferring the active named connection.
 *
 * Reuse the saved ACP selection; direct APIs come only from registered records.
 */
function initialAiProvider(aiProfileStore: AiProfileStore | undefined, apiConnectionStore: ApiConnectionStore | undefined): AiProviderConfig {
  try {
    const list = apiConnectionStore?.load();
    const active = list?.connections.find((item) => item.id === list.activeId) ?? null;
    if (active) return buildProviderConfigFromConnection(active);
  } catch {
    // Corrupt connection storage: fall through to the legacy profile.
  }
  try {
    const saved = aiProfileStore?.load();
    if (!saved || saved.kind !== "acp") return buildProviderConfig({ kind: "acp", preset: "codex", command: "", argsText: "", endpoint: "https://api.openai.com/v1", model: "", anthropicEnabled: false });
    return buildProviderConfig(saved);
  } catch {
    return buildProviderConfig({ kind: "acp", preset: "codex", command: "", argsText: "", endpoint: "https://api.openai.com/v1", model: "", anthropicEnabled: false });
  }
}

/**
 * Load the initial named-connection list without migrating.
 *
 * Migration runs once in an effect so localized default names are available;
 * the legacy single profile stays untouched either way.
 */
function initialApiConnections(apiConnectionStore: ApiConnectionStore | undefined): ApiConnectionList {
  try {
    return apiConnectionStore?.load() ?? defaultConnectionList();
  } catch {
    return defaultConnectionList();
  }
}

/**
 * Own the chat provider and the named API connections behind it.
 *
 * Storage commits before state changes; OS credentials go through the gateway
 * and never into browser storage.
 */
export function useApiConnections({ aiProfileStore, apiConnectionStore, apiConnectionGateway, notify: setNotice }: ApiConnectionsOptions) {
  const { message } = useI18n();
  const [aiProvider, setAiProviderState] = useState<AiProviderConfig>(() => initialAiProvider(aiProfileStore, apiConnectionStore));
  const [apiConnections, setApiConnections] = useState<ApiConnectionList>(() => initialApiConnections(apiConnectionStore));
  const [connectionNotice, setConnectionNotice] = useState<LocalizedText | null>(null);
  /**
   * True when stored bytes are present but unusable and must be retained.
   *
   * Initialized once from the store inspection so corrupt/unsupported/
   * duplicate payloads never become an editable empty state that overwrites
   * the original; only a missing key stays migration-eligible.
   */
  const [connectionsCorrupted] = useState<boolean>(() => {
    try {
      return apiConnectionStore?.inspect?.()?.corrupted ?? false;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    if (connectionsCorrupted) {
      setConnectionNotice(message("保存データが壊れているため上書きしません。"));
    }
  }, [connectionsCorrupted]);

  /**
   * Commit a connection list: storage first, state second.
   *
   * The sanitized whole list persists atomically in one write; the adapter
   * reports quota/private-mode failures instead of swallowing them. Corrupt
   * storage and save failures both keep the previous state and surface an
   * API-specific notice: guarded callers retain the previous provider and
   * record, so the change is not applied. Every committed write marks
   * initialization so the one-shot legacy migration never reruns, including
   * after deleting the last connection.
   */
  function persistConnections(list: ApiConnectionList): boolean {
    if (connectionsCorrupted) {
      setNotice(message("保存データが壊れているため上書きしません。"));
      return false;
    }
    const stamped: ApiConnectionList = { ...list, initialized: true };
    let saved = false;
    try {
      saved = apiConnectionStore?.save(stamped) ?? true;
    } catch {
      saved = false;
    }
    if (!saved) {
      setNotice(message("API接続先を保存できませんでした。変更は適用されませんでした。"));
      return false;
    }
    setApiConnections(stamped);
    return true;
  }

  /**
   * Replace the chat provider, resolving stable connection identity first.
   *
   * Delegates the pure identity decision to the domain resolver: ACP clears
   * the named marker, ID-carrying API configs switch without touching other
   * records, missing IDs are rejected, and same-ID edits update one record.
   * Storage commits before any state changes; failures keep the previous
   * provider and record. Returns false on persistence or identity failure.
   */
  function setAiProvider(next: AiProviderConfig): boolean {
    const decision = resolveProviderChange(apiConnections, next);
    if (decision.missing || decision.provider === null) {
      setNotice(message("指定のAPI接続先が見つかりません。選択を保持します。"));
      return false;
    }
    if (decision.persist !== null) {
      if (!persistConnections(decision.persist)) return false;
    }
    setAiProviderState(decision.provider);
    return true;
  }

  /**
   * Switch the chat to one named connection wholesale.
   *
   * Endpoint and model replace together only after the selection persists;
   * persistence failures keep the previous connection and provider. Returns
   * false when the target is missing or persistence fails.
   */
  function selectApiConnection(id: ApiConnectionId): boolean {
    const connection = apiConnections.connections.find((item) => item.id === id) ?? null;
    if (connection === null) return false;
    if (!persistConnections({ ...apiConnections, activeId: connection.id })) return false;
    setAiProviderState(buildProviderConfigFromConnection(connection));
    return true;
  }

  /**
   * Mint a fresh stable connection ID outside render.
   *
   * Collides with none of the registered IDs so credential slots stay distinct.
   */
  function mintApiConnectionId(): ApiConnectionId {
    return mintConnectionId(apiConnections.connections.map((item) => item.id)) as ApiConnectionId;
  }

  /**
   * Register a new connection, select it, and store its optional secret.
   *
   * Metadata persists first: failures keep the previous provider, record, and
   * credential with no secret written and no dialog success. Credential
   * failures after metadata success keep the selected record and surface a
   * notice; the secret can be retried from the edit dialog. Returns false on
   * metadata failure so the dialog stays open.
   */
  function addApiConnection(connection: ApiConnection, secret: string | null): boolean {
    const list: ApiConnectionList = {
      ...apiConnections,
      activeId: connection.id,
      connections: [...apiConnections.connections, connection],
    };
    if (!persistConnections(list)) return false;
    setAiProviderState(buildProviderConfigFromConnection(connection));
    if (secret !== null && apiConnectionGateway) {
      apiConnectionGateway.setConnectionCredential(connection.id, secret).catch((cause: unknown) => {
        setNotice(localizedFailure(cause, describeInvokeError));
      });
    }
    return true;
  }

  /**
   * Persist edits to one saved connection, refreshing the chat when active.
   *
   * The endpoint/model replace together only after persistence; failures keep
   * the previous record and provider. Returns false on persistence failure so
   * the dialog stays open.
   */
  function updateApiConnection(connection: ApiConnection): boolean {
    const list: ApiConnectionList = {
      ...apiConnections,
      connections: apiConnections.connections.map((item) => (item.id === connection.id ? connection : item)),
    };
    if (!persistConnections(list)) return false;
    if (list.activeId === connection.id) setAiProviderState(buildProviderConfigFromConnection(connection));
    return true;
  }

  /**
   * Delete one connection and only its OS-store credential.
   *
   * Metadata persists first: failures keep the previous record, provider, and
   * credential with no secret deleted. Credential failures after metadata
   * success keep the removed record and surface a truthful notice with an
   * explicit retry; the secret slot stays reserved under the deleted ID until
   * the retry succeeds. Other connections, legacy kind slots, and ACP
   * settings stay untouched. Returns false on metadata failure.
   */
  function deleteApiConnection(id: ApiConnectionId): boolean {
    const deleted = apiConnections.connections.find((item) => item.id === id) ?? null;
    const remaining = apiConnections.connections.filter((item) => item.id !== id);
    const list: ApiConnectionList = {
      ...apiConnections,
      activeId: apiConnections.activeId === id ? (remaining[0]?.id ?? null) : apiConnections.activeId,
      connections: remaining,
    };
    if (!persistConnections(list)) return false;
    const next = remaining.find((item) => item.id === list.activeId) ?? null;
    if (apiConnections.activeId === id) {
      setAiProviderState(next ? buildProviderConfigFromConnection(next) : defaultProviderConfig("acp"));
    }
    if (apiConnectionGateway) {
      apiConnectionGateway.deleteConnectionCredential(id).catch((cause: unknown) => {
        setDeleteCredentialFailure({ id, name: deleted?.name ?? id });
        setConnectionNotice(message("接続先を削除しましたが、OSストアの資格情報の削除に失敗しました。再試行できます。"));
        setNotice(localizedFailure(cause, describeInvokeError));
      });
    }
    return true;
  }

  /**
   * Pending OS credential deletion that failed after its record was removed.
   *
   * Retains the deleted ID and display name so the retry targets exactly the
   * orphaned slot; cleared only when the retry succeeds or the owner resets.
   */
  const [deleteCredentialFailure, setDeleteCredentialFailure] = useState<{ id: ApiConnectionId; name: string } | null>(null);

  /**
   * Retry a failed post-delete credential removal without touching records.
   *
   * Reuses the retained deleted ID; success clears the failure and its
   * notice, while another failure keeps both for a further retry.
   */
  function retryDeleteCredential() {
    const pending = deleteCredentialFailure;
    if (!pending || !apiConnectionGateway) return;
    void apiConnectionGateway.deleteConnectionCredential(pending.id).then(
      () => {
        setDeleteCredentialFailure(null);
        setConnectionNotice(null);
        setNotice(message("資格情報を削除しました。"));
      },
      (cause: unknown) => {
        setConnectionNotice(message("接続先を削除しましたが、OSストアの資格情報の削除に失敗しました。再試行できます。"));
        setNotice(localizedFailure(cause, describeInvokeError));
      },
    );
  }

  /** Named-connection controls shared by the chat switcher and settings. */
  const connectionControls: ApiConnectionControls | undefined = useMemo(() => {
    if (!apiConnectionStore) return undefined;
    return {
      list: apiConnections,
      activeId: apiConnections.activeId,
      onSelect: selectApiConnection,
      onAdd: addApiConnection,
      onUpdate: updateApiConnection,
      onDelete: deleteApiConnection,
      onMintId: mintApiConnectionId,
      connectionGateway: apiConnectionGateway,
      notice: connectionNotice,
      onRetryDeleteCredential: deleteCredentialFailure ? retryDeleteCredential : undefined,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiConnectionStore, apiConnections, apiConnectionGateway, connectionNotice, deleteCredentialFailure]);

  return { aiProvider, setAiProvider, apiConnections, connectionControls };
}
