use std::process::Command;

#[test]
fn help_lists_the_doctor_command() {
    let output = Command::new(env!("CARGO_BIN_EXE_roblox-control"))
        .arg("--help")
        .output()
        .expect("roblox-control should start");

    assert!(output.status.success());
    assert!(String::from_utf8_lossy(&output.stdout).contains("doctor"));
}

#[test]
fn doctor_json_has_a_stable_foundation_contract() {
    let output = Command::new(env!("CARGO_BIN_EXE_roblox-control"))
        .args(["doctor", "--json"])
        .output()
        .expect("roblox-control doctor should start");

    assert!(output.status.success() || output.status.code() == Some(1));
    assert!(output.stderr.is_empty());

    let report: serde_json::Value =
        serde_json::from_slice(&output.stdout).expect("doctor stdout should be one JSON document");
    assert_eq!(report["schema_version"], 1);
    assert_eq!(report["scope"], "phase_1_foundation");
    assert_eq!(report["tools"].as_array().map(Vec::len), Some(6));
    assert!(
        report["tools"]
            .as_array()
            .is_some_and(|tools| tools.iter().all(|tool| {
                tool["id"].is_string()
                    && tool["display_name"].is_string()
                    && tool["status"].is_string()
            }))
    );
    let codex = report["tools"]
        .as_array()
        .and_then(|tools| tools.iter().find(|tool| tool["id"] == "codex"))
        .expect("doctor report should include Codex CLI");
    assert_eq!(codex["required"], false);
}
