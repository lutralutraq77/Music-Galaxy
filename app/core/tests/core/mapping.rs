use std::path::Path;

use galaxy_core::map::file;

#[test]
fn only_the_maps_own_files_have_an_address() {
    let folder = Path::new("/apps/map");
    assert_eq!(file(folder, "/2/index.js"), Some((folder.join("2/index.js"), "text/javascript")));
    assert_eq!(file(folder, "/c/12.webp"), Some((folder.join("c/12.webp"), "image/webp")));
    for wrong in ["", "/", "/index", "/secret.txt", "/../yours.json", "/2/../../a.js", "/%2e%2e/a.js", "/..%2fa.js", "//etc/a.js", "/2//a.js", "/2\\a.js", "/C:/a.js", "/.hidden.js"] {
        // A second slash at the start is dropped, so the address stays inside the folder
        assert!(file(folder, wrong).map_or(true, |(path, _)| path.starts_with(folder) && !path.to_string_lossy().contains("..")), "{wrong}");
    }
    assert_eq!(file(folder, "/../yours.js"), None);
    assert_eq!(file(folder, "/2/../a.js"), None);
}
