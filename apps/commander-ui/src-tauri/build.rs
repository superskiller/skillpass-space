fn main() {
    println!("cargo:rerun-if-changed=src/macos_speech.m");

    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let out_dir = std::env::var("OUT_DIR").expect("OUT_DIR missing");
        let target_arch = std::env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default();
        let clang_arch = match target_arch.as_str() {
            "aarch64" => "arm64",
            "x86_64" => "x86_64",
            other => panic!("Unsupported macOS arch for macos_speech.m: {other}"),
        };
        let obj_path = format!("{out_dir}/macos_speech.o");
        let lib_path = format!("{out_dir}/libmacos_speech.a");

        let status = std::process::Command::new("clang")
            .args([
                "-c",
                "-fobjc-arc",
                "-O2",
                "-arch",
                clang_arch,
                "-mmacosx-version-min=11.0",
                "src/macos_speech.m",
                "-o",
                &obj_path,
            ])
            .status()
            .expect("failed to execute clang for src/macos_speech.m");
        assert!(status.success(), "clang failed compiling src/macos_speech.m ({status})");

        let ar_status = std::process::Command::new("ar")
            .args(["rcs", &lib_path, &obj_path])
            .status()
            .expect("failed to execute ar for libmacos_speech.a");
        assert!(ar_status.success(), "ar failed archiving libmacos_speech.a ({ar_status})");

        println!("cargo:rustc-link-search=native={out_dir}");
        println!("cargo:rustc-link-lib=static=macos_speech");
        println!("cargo:rustc-link-lib=framework=Foundation");
        println!("cargo:rustc-link-lib=framework=Speech");
        println!("cargo:rustc-link-lib=framework=AVFoundation");
        println!("cargo:rustc-link-lib=framework=ApplicationServices");
    }

    tauri_build::build()
}
