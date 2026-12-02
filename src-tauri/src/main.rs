#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

/// Start the desktop application, or with `mcp <folder>` serve that folder to an MCP client over stdio.
fn main() {
    let mut args = std::env::args_os().skip(1);
    if args.next().is_some_and(|arg| arg == "mcp") {
        let Some(folder) = args.next() else {
            eprintln!("usage: marxen mcp <workspace folder>");
            std::process::exit(2);
        };
        if let Err(error) = marxen_lib::run_mcp(std::path::Path::new(&folder)) {
            eprintln!("marxen mcp: {error}");
            std::process::exit(1);
        }
        return;
    }
    marxen_lib::run();
}
