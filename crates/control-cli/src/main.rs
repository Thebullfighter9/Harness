use std::process::ExitCode;

use clap::{Parser, Subcommand};
use roblox_control::{doctor, host};

#[derive(Debug, Parser)]
#[command(name = "roblox-control", version, about)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Inspect the required foundation tools without changing the system.
    Doctor {
        /// Emit one JSON document to stdout.
        #[arg(long)]
        json: bool,
    },
    /// Run the bounded read-only local control host over standard input and output.
    Host {
        /// Use UTF-8 newline-delimited JSON-RPC 2.0 over standard input and output.
        #[arg(long)]
        stdio: bool,
    },
}

fn main() -> ExitCode {
    let cli = Cli::parse();

    match cli.command {
        Command::Doctor { json } => doctor::execute(json),
        Command::Host { stdio: true } => host::run_stdio(),
        Command::Host { stdio: false } => {
            eprintln!("roblox-control host requires --stdio");
            ExitCode::from(2)
        }
    }
}
