use std::process::Command;

fn main() {
    println!("cargo:rerun-if-changed=../../scripts/update-icons.sh");
    println!("cargo:rerun-if-changed=../assets/voicebox.icon");

    let status = Command::new("bash")
        .args(["../../scripts/update-icons.sh", "--compile"])
        .status()
        .expect("Could not run the macOS icon compiler");
    assert!(status.success(), "macOS icon compilation failed");

    tauri_build::build();
}
