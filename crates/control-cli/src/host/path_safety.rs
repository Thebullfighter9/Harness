use std::{
    collections::HashSet,
    fs,
    path::{Component, Path, PathBuf},
};

#[cfg(windows)]
use std::os::windows::fs::MetadataExt;

const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PathSafetyError {
    NotAbsoluteLocal,
    UnsafeSyntax,
    Missing,
    EscapesRoot,
    ScanLimit,
}

pub fn validate_absolute_local(path: &Path) -> Result<(), PathSafetyError> {
    let display = path.as_os_str().to_string_lossy();
    if display.starts_with(r"\\")
        || display.starts_with(r"\\?\")
        || display.starts_with(r"\\.\")
        || display.starts_with(r"\??\")
    {
        return Err(PathSafetyError::UnsafeSyntax);
    }
    if !path.is_absolute() {
        return Err(PathSafetyError::NotAbsoluteLocal);
    }
    for component in path.components() {
        if matches!(component, Component::CurDir | Component::ParentDir) {
            return Err(PathSafetyError::UnsafeSyntax);
        }
    }
    let bytes = display.as_bytes();
    let drive_colon = bytes.get(1).is_some_and(|byte| *byte == b':');
    let colon_count = bytes
        .iter()
        .fold(0_usize, |count, byte| count + usize::from(*byte == b':'));
    if colon_count > usize::from(drive_colon) {
        return Err(PathSafetyError::UnsafeSyntax);
    }
    Ok(())
}

pub fn validate_relative(path: &Path) -> Result<(), PathSafetyError> {
    if path.is_absolute() || path.as_os_str().is_empty() {
        return Err(PathSafetyError::UnsafeSyntax);
    }
    let display = path.as_os_str().to_string_lossy();
    if display.contains(':') || display.starts_with(r"\\") {
        return Err(PathSafetyError::UnsafeSyntax);
    }
    for component in path.components() {
        if !matches!(component, Component::Normal(_)) {
            return Err(PathSafetyError::UnsafeSyntax);
        }
    }
    Ok(())
}

pub fn canonical_root(path: &Path) -> Result<PathBuf, PathSafetyError> {
    validate_absolute_local(path)?;
    let metadata = fs::symlink_metadata(path).map_err(|_| PathSafetyError::Missing)?;
    if metadata.file_type().is_symlink() || metadata_is_reparse_point(&metadata) {
        return Err(PathSafetyError::UnsafeSyntax);
    }
    fs::canonicalize(path).map_err(|_| PathSafetyError::Missing)
}

pub fn canonical_existing_beneath(
    root: &Path,
    relative: &Path,
) -> Result<PathBuf, PathSafetyError> {
    validate_relative(relative)?;
    let candidate = root.join(relative);
    let canonical = fs::canonicalize(candidate).map_err(|_| PathSafetyError::Missing)?;
    if !canonical.starts_with(root) {
        return Err(PathSafetyError::EscapesRoot);
    }
    Ok(canonical)
}

pub fn bounded_file_count(
    root: &Path,
    maximum_depth: usize,
    maximum_files: usize,
) -> Result<usize, PathSafetyError> {
    let root = fs::canonicalize(root).map_err(|_| PathSafetyError::Missing)?;
    let mut pending = vec![(root.clone(), 0_usize)];
    let mut visited_directories = HashSet::new();
    let mut files = 0_usize;
    let mut visited_entries = 0_usize;
    let maximum_entries = maximum_files.saturating_mul(4).max(64);
    while let Some((directory, depth)) = pending.pop() {
        if depth > maximum_depth {
            return Err(PathSafetyError::ScanLimit);
        }
        let directory = fs::canonicalize(directory).map_err(|_| PathSafetyError::Missing)?;
        if !directory.starts_with(&root) {
            return Err(PathSafetyError::EscapesRoot);
        }
        if !visited_directories.insert(directory.clone()) {
            continue;
        }
        for entry in fs::read_dir(&directory).map_err(|_| PathSafetyError::Missing)? {
            let entry = entry.map_err(|_| PathSafetyError::Missing)?;
            visited_entries = visited_entries.saturating_add(1);
            if visited_entries > maximum_entries {
                return Err(PathSafetyError::ScanLimit);
            }
            let entry_path = entry.path();
            let metadata =
                fs::symlink_metadata(&entry_path).map_err(|_| PathSafetyError::Missing)?;
            let is_reparse =
                metadata.file_type().is_symlink() || metadata_is_reparse_point(&metadata);
            let resolved_path = if is_reparse {
                let canonical =
                    fs::canonicalize(&entry_path).map_err(|_| PathSafetyError::Missing)?;
                if !canonical.starts_with(&root) {
                    return Err(PathSafetyError::EscapesRoot);
                }
                canonical
            } else {
                entry_path
            };
            let resolved_metadata =
                fs::metadata(&resolved_path).map_err(|_| PathSafetyError::Missing)?;
            if resolved_metadata.is_dir() {
                pending.push((resolved_path, depth + 1));
            } else if resolved_metadata.is_file() {
                files += 1;
                if files > maximum_files {
                    return Err(PathSafetyError::ScanLimit);
                }
            }
        }
    }
    Ok(files)
}

fn has_reparse_attribute(attributes: u32) -> bool {
    attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

#[cfg(windows)]
pub(crate) fn metadata_is_reparse_point(metadata: &fs::Metadata) -> bool {
    has_reparse_attribute(metadata.file_attributes())
}

#[cfg(not(windows))]
pub(crate) fn metadata_is_reparse_point(_: &fs::Metadata) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relative_paths_reject_traversal_and_ads() {
        assert_eq!(
            validate_relative(Path::new("../secret")),
            Err(PathSafetyError::UnsafeSyntax)
        );
        assert_eq!(
            validate_relative(Path::new("file.txt:secret")),
            Err(PathSafetyError::UnsafeSyntax)
        );
        assert!(validate_relative(Path::new("generated/SourceFingerprint.luau")).is_ok());
    }

    #[test]
    fn reparse_attribute_predicate_is_exact() {
        assert!(has_reparse_attribute(FILE_ATTRIBUTE_REPARSE_POINT));
        assert!(has_reparse_attribute(FILE_ATTRIBUTE_REPARSE_POINT | 0x10));
        assert!(!has_reparse_attribute(0x10));
    }

    #[cfg(windows)]
    #[test]
    fn directory_link_escape_is_rejected_when_link_creation_is_permitted() {
        use std::os::windows::fs::symlink_dir;

        let unique = format!(
            "rbx-control-path-test-{}-{}",
            std::process::id(),
            crate::host::protocol::now_ms()
        );
        let base = std::env::temp_dir().join(unique);
        let root = base.join("root");
        let outside = base.join("outside");
        fs::create_dir_all(&root).expect("create root");
        fs::create_dir_all(&outside).expect("create outside");
        fs::write(outside.join("secret.txt"), b"secret").expect("write outside file");
        let link = root.join("escape");
        if symlink_dir(&outside, &link).is_ok() {
            assert_eq!(
                bounded_file_count(&root, 4, 16),
                Err(PathSafetyError::EscapesRoot)
            );
        }
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn empty_directory_fanout_is_bounded_by_the_entry_limit() {
        let unique = format!(
            "rbx-control-fanout-test-{}-{}",
            std::process::id(),
            crate::host::protocol::now_ms()
        );
        let root = std::env::temp_dir().join(unique);
        fs::create_dir_all(&root).expect("create root");
        for index in 0..65 {
            fs::create_dir(root.join(index.to_string())).expect("create empty directory");
        }
        assert_eq!(
            bounded_file_count(&root, 2, 1),
            Err(PathSafetyError::ScanLimit)
        );
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(windows)]
    #[test]
    fn windows_paths_reject_devices_unc_and_ads() {
        assert_eq!(
            validate_absolute_local(Path::new(r"\\server\share\file")),
            Err(PathSafetyError::UnsafeSyntax)
        );
        assert_eq!(
            validate_absolute_local(Path::new(r"\\?\C:\file")),
            Err(PathSafetyError::UnsafeSyntax)
        );
        assert_eq!(
            validate_absolute_local(Path::new(r"C:\file.txt:secret")),
            Err(PathSafetyError::UnsafeSyntax)
        );
        assert!(validate_absolute_local(Path::new(r"C:\Workspace\RBXControl")).is_ok());
    }
}
