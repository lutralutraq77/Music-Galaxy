use std::path::Path;
use std::process::ExitCode;

fn main() -> ExitCode {
    let arguments: Vec<String> = std::env::args_os().skip(1).map(|text| text.to_string_lossy().into_owned()).collect();
    let arguments: Vec<&str> = arguments.iter().map(String::as_str).collect();
    let setting = |name: &str| std::env::var_os(name).map(|value| value.to_string_lossy().into_owned());
    let output = &mut std::io::stdout();
    match engine_server::command(&arguments, setting, Path::new("/data"), engine_server::PORT, output) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
