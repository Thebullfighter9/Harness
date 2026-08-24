use std::{
    io::{BufRead, BufReader, Read, Write},
    process::{Command, Output, Stdio},
    time::{Duration, Instant},
};

use serde_json::{Value, json};

fn initialize_request(id: u64) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "initialize",
        "params": {
            "protocolVersion": "1.0",
            "clientName": "rbx-control-desktop",
            "clientVersion": "host-contract-test",
            "capabilities": {
                "notifications": true,
                "cancellation": true,
                "required": ["notifications", "cancellation"]
            }
        }
    })
}

fn run_host(lines: impl IntoIterator<Item = String>) -> Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_roblox-control"))
        .args(["host", "--stdio"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("host should start");
    let mut stdin = child.stdin.take().expect("host stdin");
    let mut stdout = BufReader::new(child.stdout.take().expect("host stdout"));
    let mut captured = Vec::new();
    for line in lines {
        writeln!(stdin, "{line}").expect("write request");
        stdin.flush().expect("flush request");
        loop {
            let mut output_line = String::new();
            assert!(
                stdout.read_line(&mut output_line).expect("read response") > 0,
                "host closed before responding"
            );
            captured.extend_from_slice(output_line.as_bytes());
            let value: Value =
                serde_json::from_str(output_line.trim_end()).expect("host line must be JSON");
            if value.get("id").is_some() {
                break;
            }
        }
    }
    drop(stdin);
    stdout
        .read_to_end(&mut captured)
        .expect("drain host output");
    let mut output = child.wait_with_output().expect("host should stop");
    output.stdout = captured;
    output
}

fn parsed_lines(output: &Output) -> Vec<Value> {
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(|line| serde_json::from_str(line).expect("each stdout line must be JSON"))
        .collect()
}

fn response(lines: &[Value], id: u64) -> &Value {
    lines
        .iter()
        .find(|line| line.get("id") == Some(&Value::from(id)))
        .unwrap_or_else(|| panic!("missing response id {id}"))
}

fn assert_observation_categories(value: &Value) {
    match value {
        Value::Object(object) => {
            if object.contains_key("availability")
                && object.contains_key("evidence")
                && object.contains_key("checkedAtMs")
                && object.contains_key("reason")
            {
                assert!(
                    object.contains_key("reasonCategory"),
                    "observation is missing reasonCategory: {value}"
                );
                if matches!(
                    object.get("availability").and_then(Value::as_str),
                    Some("degraded" | "unavailable")
                ) {
                    assert!(
                        object
                            .get("reasonCategory")
                            .and_then(Value::as_str)
                            .is_some_and(|category| !category.is_empty()),
                        "incomplete terminal observation is uncategorized: {value}"
                    );
                }
            }
            for child in object.values() {
                assert_observation_categories(child);
            }
        }
        Value::Array(items) => {
            for child in items {
                assert_observation_categories(child);
            }
        }
        _ => {}
    }
}

fn read_until_response(
    reader: &mut BufReader<impl Read>,
    captured: &mut Vec<Value>,
    id: u64,
) -> Value {
    loop {
        let mut line = String::new();
        assert!(reader.read_line(&mut line).expect("read host line") > 0);
        let value: Value = serde_json::from_str(line.trim_end()).expect("host line must be JSON");
        captured.push(value.clone());
        if value.get("id") == Some(&Value::from(id)) {
            return value;
        }
    }
}

fn read_until_method(
    reader: &mut BufReader<impl Read>,
    captured: &mut Vec<Value>,
    method: &str,
) -> Value {
    loop {
        let mut line = String::new();
        assert!(reader.read_line(&mut line).expect("read host line") > 0);
        let value: Value = serde_json::from_str(line.trim_end()).expect("host line must be JSON");
        captured.push(value.clone());
        if value.get("method").and_then(Value::as_str) == Some(method) {
            return value;
        }
    }
}

#[test]
fn help_lists_the_bounded_stdio_host() {
    let output = Command::new(env!("CARGO_BIN_EXE_roblox-control"))
        .arg("--help")
        .output()
        .expect("roblox-control should start");
    assert!(output.status.success());
    assert!(String::from_utf8_lossy(&output.stdout).contains("host"));

    let output = Command::new(env!("CARGO_BIN_EXE_roblox-control"))
        .args(["host", "--help"])
        .output()
        .expect("host help should start");
    assert!(output.status.success());
    assert!(String::from_utf8_lossy(&output.stdout).contains("--stdio"));
}

#[test]
fn jsonl_handshake_observation_pages_and_shutdown_have_safe_shapes() {
    let requests = [
        initialize_request(1),
        json!({"jsonrpc":"2.0","id":2,"method":"health/get"}),
        json!({"jsonrpc":"2.0","id":3,"method":"snapshot/get"}),
        json!({"jsonrpc":"2.0","id":4,"method":"projects/list"}),
        json!({"jsonrpc":"2.0","id":5,"method":"activity/list","params":{"limit":10}}),
        json!({"jsonrpc":"2.0","id":6,"method":"shutdown"}),
    ]
    .into_iter()
    .map(|request| request.to_string());
    let output = run_host(requests);
    assert!(output.status.success());
    assert!(output.stderr.is_empty());
    let lines = parsed_lines(&output);

    let initialize = &response(&lines, 1)["result"];
    assert_eq!(initialize["protocolVersion"], "1.0");
    assert_eq!(
        initialize["protocolFingerprint"],
        roblox_control::host::protocol_fingerprint()
    );
    assert_eq!(initialize["limits"]["maxInFlightRequests"], 1);
    assert_eq!(response(&lines, 2)["result"]["protocolVersion"], "1.0");

    let snapshot = &response(&lines, 3)["result"];
    assert_observation_categories(snapshot);
    for field in [
        "snapshotToken",
        "overall",
        "host",
        "projects",
        "selectedProject",
        "toolchain",
        "studio",
        "rojo",
        "studioMcp",
        "warnings",
        "activity",
        "activeRefresh",
        "lastRefresh",
        "timestamps",
        "providerTimedOut",
    ] {
        assert!(
            snapshot.get(field).is_some(),
            "missing snapshot field {field}"
        );
    }
    assert_eq!(
        response(&lines, 4)["result"]["projects"]
            .as_array()
            .map(Vec::len),
        Some(1)
    );
    assert!(response(&lines, 5)["result"]["events"].is_array());
    assert_eq!(response(&lines, 6)["result"], json!({"accepted": true}));

    let public_json = serde_json::to_string(&lines).expect("serialize captured protocol");
    assert!(
        !public_json.contains("C:\\\\"),
        "public protocol leaked an absolute path"
    );
    assert!(
        !public_json.contains("processId"),
        "public protocol leaked a process ID field"
    );
    assert!(
        !public_json.contains("\"pid\""),
        "public protocol leaked a PID field"
    );
}

#[test]
fn real_provider_refresh_succeeds_with_phase_diagnostics() {
    let mut child = Command::new(env!("CARGO_BIN_EXE_roblox-control"))
        .args(["host", "--stdio"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("real provider host should start");
    let mut stdin = child.stdin.take().expect("host stdin");
    let mut stdout = BufReader::new(child.stdout.take().expect("host stdout"));
    let mut captured = Vec::new();

    writeln!(stdin, "{}", initialize_request(1)).expect("write initialize");
    stdin.flush().expect("flush initialize");
    read_until_response(&mut stdout, &mut captured, 1);

    let refresh_started = Instant::now();
    writeln!(
        stdin,
        "{}",
        json!({"jsonrpc":"2.0","id":2,"method":"refresh/start","params":{"deadlineMs":15000}})
    )
    .expect("write refresh");
    stdin.flush().expect("flush refresh");
    let start = read_until_response(&mut stdout, &mut captured, 2);
    assert_eq!(start["result"]["state"], "Queued");
    let terminal = read_until_method(&mut stdout, &mut captured, "refresh/completed");
    let elapsed = refresh_started.elapsed();
    let progress = captured
        .iter()
        .filter(|value| value.get("method") == Some(&Value::from("refresh/progress")))
        .map(|value| {
            (
                value["params"]["provider"]
                    .as_str()
                    .unwrap_or("invalid-provider"),
                value["params"]["availability"]
                    .as_str()
                    .unwrap_or("invalid-availability"),
            )
        })
        .collect::<Vec<_>>();
    assert_eq!(
        terminal["params"]["outcome"], "Succeeded",
        "real refresh did not complete successfully after {elapsed:?}; provider phases: {progress:?}"
    );
    assert_eq!(
        progress.len(),
        5,
        "real refresh did not report every provider phase after {elapsed:?}: {progress:?}"
    );
    assert!(
        elapsed < Duration::from_millis(3_500),
        "real refresh exceeded the enforced provider deadline margin: {elapsed:?}; phases: {progress:?}"
    );

    writeln!(
        stdin,
        "{}",
        json!({"jsonrpc":"2.0","id":3,"method":"shutdown"})
    )
    .expect("write shutdown");
    stdin.flush().expect("flush shutdown");
    read_until_response(&mut stdout, &mut captured, 3);
    drop(stdin);
    let mut remainder = String::new();
    stdout.read_to_string(&mut remainder).expect("drain output");
    let output = child.wait_with_output().expect("real host should stop");
    assert!(output.status.success());
    assert!(output.stderr.is_empty());
}

#[test]
fn jsonl_errors_are_structured_and_oversized_input_recovers() {
    let lines = vec![
        "x".repeat(65_537),
        "{".to_owned(),
        json!({"jsonrpc":"2.0","id":1,"method":"health/get"}).to_string(),
        json!({
            "jsonrpc":"2.0","id":2,"method":"initialize","params":{
                "protocolVersion":"2.0","clientName":"rbx-control-desktop","clientVersion":"test",
                "capabilities":{"notifications":true,"cancellation":true,"required":[]}
            }
        })
        .to_string(),
        json!({
            "jsonrpc":"2.0","id":3,"method":"initialize","params":{
                "protocolVersion":"1.0","clientName":"rbx-control-desktop","clientVersion":"test",
                "capabilities":{"notifications":true,"cancellation":true,"required":["filesystem"]}
            }
        })
        .to_string(),
        initialize_request(4).to_string(),
        json!({"jsonrpc":"2.0","id":5,"method":"unsafe/launch"}).to_string(),
        json!({"jsonrpc":"2.0","id":5,"method":"health/get"}).to_string(),
        json!({"jsonrpc":"2.0","id":6,"method":"shutdown"}).to_string(),
    ];
    let output = run_host(lines);
    assert!(output.status.success());
    assert!(output.stderr.is_empty());
    let lines = parsed_lines(&output);
    let codes = lines
        .iter()
        .filter_map(|line| line.pointer("/error/data/code").and_then(Value::as_str))
        .collect::<Vec<_>>();
    for expected in [
        "RBX_HOST_REQUEST_TOO_LARGE",
        "RBX_HOST_PARSE_ERROR",
        "RBX_HOST_NOT_INITIALIZED",
        "RBX_HOST_PROTOCOL_INCOMPATIBLE",
        "RBX_HOST_CAPABILITY_UNSUPPORTED",
        "RBX_HOST_METHOD_NOT_FOUND",
        "RBX_HOST_DUPLICATE_REQUEST_ID",
    ] {
        assert!(
            codes.contains(&expected),
            "missing structured error {expected}"
        );
    }
    assert_eq!(response(&lines, 4)["result"]["protocolVersion"], "1.0");
    assert_eq!(response(&lines, 6)["result"]["accepted"], true);
}

#[test]
fn delayed_fake_provider_cancel_is_deterministic_and_shutdown_joins() {
    let started = Instant::now();
    let mut child = Command::new(env!("CARGO_BIN_EXE_roblox-control"))
        .args(["host", "--stdio"])
        .env(
            roblox_control::host::TEST_PROVIDER_SCENARIO_ENV,
            roblox_control::host::DELAYED_CANCELLABLE_SCENARIO,
        )
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("delayed smoke host should start");
    let mut stdin = child.stdin.take().expect("host stdin");
    let mut stdout = BufReader::new(child.stdout.take().expect("host stdout"));
    let mut captured = Vec::new();

    writeln!(stdin, "{}", initialize_request(1)).expect("write initialize");
    stdin.flush().expect("flush initialize");
    let initialize = read_until_response(&mut stdout, &mut captured, 1);
    assert_eq!(initialize["result"]["protocolVersion"], "1.0");

    writeln!(
        stdin,
        "{}",
        json!({"jsonrpc":"2.0","id":2,"method":"refresh/start","params":{"deadlineMs":5000}})
    )
    .expect("write refresh start");
    stdin.flush().expect("flush refresh start");
    let start = read_until_response(&mut stdout, &mut captured, 2);
    assert_eq!(start["result"]["state"], "Queued");
    let operation_token = start["result"]["operationToken"]
        .as_str()
        .expect("operation token")
        .to_owned();

    writeln!(
        stdin,
        "{}",
        json!({"jsonrpc":"2.0","id":3,"method":"refresh/cancel","params":{"operationToken":operation_token}})
    )
    .expect("write refresh cancel");
    stdin.flush().expect("flush refresh cancel");
    let cancel = read_until_response(&mut stdout, &mut captured, 3);
    assert_eq!(cancel["result"]["state"], "Cancelling");

    writeln!(
        stdin,
        "{}",
        json!({"jsonrpc":"2.0","id":4,"method":"shutdown"})
    )
    .expect("write shutdown");
    stdin.flush().expect("flush shutdown");
    drop(stdin);
    let mut remainder = String::new();
    stdout
        .read_to_string(&mut remainder)
        .expect("drain host output");
    captured.extend(
        remainder
            .lines()
            .map(|line| serde_json::from_str(line).expect("remaining host line must be JSON")),
    );
    let output = child
        .wait_with_output()
        .expect("delayed smoke host should stop");
    assert!(output.status.success());
    assert!(output.stderr.is_empty());
    assert!(started.elapsed() < Duration::from_secs(3));
    assert_eq!(response(&captured, 4)["result"]["accepted"], true);
    let start_response_index = captured
        .iter()
        .position(|value| value.get("id") == Some(&Value::from(2)))
        .expect("refresh start response index");
    let started_notification_index = captured
        .iter()
        .position(|value| value.get("method") == Some(&Value::from("refresh/started")))
        .expect("refresh started notification index");
    assert!(
        start_response_index < started_notification_index,
        "refresh side effects must start only after the live request response is emitted"
    );
    let completed = captured
        .iter()
        .filter(|value| value.get("method") == Some(&Value::from("refresh/completed")))
        .collect::<Vec<_>>();
    assert_eq!(completed.len(), 1);
    assert_eq!(completed[0]["params"]["outcome"], "Cancelled");
    assert_eq!(completed[0]["params"]["state"], "Completed");
}

#[test]
#[expect(
    clippy::too_many_lines,
    reason = "the child-process regression keeps cancellation, capacity, late-result, and shutdown evidence together"
)]
fn noncooperative_request_can_be_cancelled_without_late_action_or_duplicate_response() {
    let mut child = Command::new(env!("CARGO_BIN_EXE_roblox-control"))
        .args(["host", "--stdio"])
        .env(
            roblox_control::host::TEST_PROVIDER_SCENARIO_ENV,
            roblox_control::host::NONCOOPERATIVE_REQUEST_SCENARIO,
        )
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("request lifecycle host should start");
    let mut stdin = child.stdin.take().expect("host stdin");
    let mut stdout = BufReader::new(child.stdout.take().expect("host stdout"));
    let mut captured = Vec::new();

    writeln!(stdin, "{}", initialize_request(1)).expect("write initialize");
    stdin.flush().expect("flush initialize");
    assert_eq!(
        read_until_response(&mut stdout, &mut captured, 1)["result"]["protocolVersion"],
        "1.0"
    );
    let lifecycle_started = Instant::now();
    writeln!(
        stdin,
        "{}",
        json!({"jsonrpc":"2.0","id":2,"method":"refresh/start","params":{"deadlineMs":5000}})
    )
    .expect("write delayed refresh request");
    stdin.flush().expect("flush delayed refresh request");
    std::thread::sleep(Duration::from_millis(50));
    writeln!(
        stdin,
        "{}",
        json!({"jsonrpc":"2.0","id":3,"method":"health/get"})
    )
    .expect("write capacity request");
    stdin.flush().expect("flush capacity request");
    let capacity = read_until_response(&mut stdout, &mut captured, 3);
    assert_eq!(
        capacity["error"]["data"]["code"],
        "RBX_HOST_TOO_MANY_REQUESTS"
    );

    writeln!(
        stdin,
        "{}",
        json!({"jsonrpc":"2.0","method":"$/cancelRequest","params":{"id":2}})
    )
    .expect("write request cancellation");
    stdin.flush().expect("flush request cancellation");
    let cancelled = read_until_response(&mut stdout, &mut captured, 2);
    assert_eq!(cancelled["error"]["data"]["code"], "RBX_HOST_CANCELLED");

    std::thread::sleep(Duration::from_millis(5_700));
    writeln!(
        stdin,
        "{}",
        json!({"jsonrpc":"2.0","id":4,"method":"snapshot/get"})
    )
    .expect("write post-cancel request");
    stdin.flush().expect("flush post-cancel request");
    let after = read_until_response(&mut stdout, &mut captured, 4);
    assert!(after.get("result").is_some());
    writeln!(
        stdin,
        "{}",
        json!({"jsonrpc":"2.0","method":"$/cancelRequest","params":{"id":4}})
    )
    .expect("write completed cancellation");
    writeln!(
        stdin,
        "{}",
        json!({"jsonrpc":"2.0","id":5,"method":"shutdown"})
    )
    .expect("write shutdown");
    stdin.flush().expect("flush shutdown");
    assert_eq!(
        read_until_response(&mut stdout, &mut captured, 5)["result"]["accepted"],
        true
    );
    drop(stdin);
    let mut remainder = String::new();
    stdout.read_to_string(&mut remainder).expect("drain output");
    captured.extend(
        remainder
            .lines()
            .map(|line| serde_json::from_str(line).expect("remaining line must be JSON")),
    );
    let output = child.wait_with_output().expect("host should stop");
    assert!(output.status.success());
    assert!(output.stderr.is_empty());
    assert!(lifecycle_started.elapsed() < Duration::from_secs(7));
    assert_eq!(
        captured
            .iter()
            .filter(|value| value.get("id") == Some(&Value::from(2)))
            .count(),
        1
    );
    assert_eq!(
        captured
            .iter()
            .filter(|value| value.get("id") == Some(&Value::from(4)))
            .count(),
        1,
        "cancelling a completed request must not emit another response"
    );
    assert!(
        captured
            .iter()
            .all(|value| value.get("method") != Some(&Value::from("refresh/started"))),
        "the cancelled late PostAction must never start a refresh"
    );
}

#[test]
fn noncooperative_request_times_out_and_shutdown_does_not_wait_for_late_work() {
    let mut child = Command::new(env!("CARGO_BIN_EXE_roblox-control"))
        .args(["host", "--stdio"])
        .env(
            roblox_control::host::TEST_PROVIDER_SCENARIO_ENV,
            roblox_control::host::NONCOOPERATIVE_REQUEST_SCENARIO,
        )
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("timeout host should start");
    let mut stdin = child.stdin.take().expect("host stdin");
    let mut stdout = BufReader::new(child.stdout.take().expect("host stdout"));
    let mut captured = Vec::new();
    writeln!(stdin, "{}", initialize_request(1)).expect("write initialize");
    stdin.flush().expect("flush initialize");
    read_until_response(&mut stdout, &mut captured, 1);
    let lifecycle_started = Instant::now();
    writeln!(
        stdin,
        "{}",
        json!({"jsonrpc":"2.0","id":2,"method":"refresh/start","params":{"deadlineMs":5000}})
    )
    .expect("write timeout request");
    stdin.flush().expect("flush timeout request");
    let timeout = read_until_response(&mut stdout, &mut captured, 2);
    assert_eq!(timeout["error"]["data"]["code"], "RBX_HOST_TIMEOUT");
    writeln!(
        stdin,
        "{}",
        json!({"jsonrpc":"2.0","id":3,"method":"shutdown"})
    )
    .expect("write shutdown");
    stdin.flush().expect("flush shutdown");
    assert_eq!(
        read_until_response(&mut stdout, &mut captured, 3)["result"]["accepted"],
        true
    );
    drop(stdin);
    let mut remainder = String::new();
    stdout.read_to_string(&mut remainder).expect("drain output");
    captured.extend(
        remainder
            .lines()
            .map(|line| serde_json::from_str(line).expect("remaining line must be JSON")),
    );
    let output = child.wait_with_output().expect("timeout host should stop");
    assert!(output.status.success());
    assert!(output.stderr.is_empty());
    assert!(
        lifecycle_started.elapsed() < Duration::from_millis(5_800),
        "shutdown waited too long for late request work: {:?}",
        lifecycle_started.elapsed()
    );
    assert_eq!(
        captured
            .iter()
            .filter(|value| value.get("id") == Some(&Value::from(2)))
            .count(),
        1
    );
    assert!(
        captured
            .iter()
            .all(|value| value.get("method") != Some(&Value::from("refresh/started")))
    );
}

#[test]
fn noncooperative_provider_times_out_in_an_isolated_child_and_shutdown_is_bounded() {
    let startup_started = Instant::now();
    let mut child = Command::new(env!("CARGO_BIN_EXE_roblox-control"))
        .args(["host", "--stdio"])
        .env(
            roblox_control::host::TEST_PROVIDER_SCENARIO_ENV,
            roblox_control::host::NONCOOPERATIVE_PROVIDER_SCENARIO,
        )
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("provider deadline host should start");
    let mut stdin = child.stdin.take().expect("host stdin");
    let mut stdout = BufReader::new(child.stdout.take().expect("host stdout"));
    let mut captured = Vec::new();
    writeln!(stdin, "{}", initialize_request(1)).expect("write initialize");
    stdin.flush().expect("flush initialize");
    read_until_response(&mut stdout, &mut captured, 1);
    assert!(startup_started.elapsed() < Duration::from_millis(4_500));
    let refresh_started = Instant::now();
    writeln!(
        stdin,
        "{}",
        json!({"jsonrpc":"2.0","id":2,"method":"refresh/start","params":{"deadlineMs":5000}})
    )
    .expect("write refresh");
    stdin.flush().expect("flush refresh");
    read_until_response(&mut stdout, &mut captured, 2);
    let terminal = read_until_method(&mut stdout, &mut captured, "refresh/completed");
    assert_eq!(terminal["params"]["outcome"], "TimedOut");
    writeln!(
        stdin,
        "{}",
        json!({"jsonrpc":"2.0","id":3,"method":"snapshot/get"})
    )
    .expect("write snapshot");
    stdin.flush().expect("flush snapshot");
    let snapshot = read_until_response(&mut stdout, &mut captured, 3);
    assert_eq!(snapshot["result"]["providerTimedOut"], true);
    assert_eq!(
        snapshot["result"]["projects"].as_array().map(Vec::len),
        Some(1),
        "the registered project identity must remain visible as unknown"
    );
    assert_eq!(
        snapshot["result"]["projects"][0]["availability"], "unknown",
        "late Ready project data must not enter the snapshot"
    );
    assert_eq!(snapshot["result"]["projects"][0]["evidence"], "unknown");
    assert_eq!(
        snapshot["result"]["projects"][0]["reasonCategory"],
        "observation_incomplete"
    );
    assert_eq!(
        snapshot["result"]["projects"][0]["validationState"],
        "unknown"
    );
    writeln!(
        stdin,
        "{}",
        json!({"jsonrpc":"2.0","id":4,"method":"shutdown"})
    )
    .expect("write shutdown");
    stdin.flush().expect("flush shutdown");
    read_until_response(&mut stdout, &mut captured, 4);
    drop(stdin);
    let mut remainder = String::new();
    stdout.read_to_string(&mut remainder).expect("drain output");
    let output = child.wait_with_output().expect("provider host should stop");
    assert!(output.status.success());
    assert!(output.stderr.is_empty());
    assert!(refresh_started.elapsed() < Duration::from_millis(1_500));
}
