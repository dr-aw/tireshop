#!/usr/bin/env bash
# Called from the project root only when the pinned tool is missing.
install_backup_tool() {
  local tool=$1 profile=$2 configs root file
  local -a cmd=(mise) files=(mise.toml)
  if [[ -n "$profile" ]]; then
    cmd+=(-E "$profile")
    files+=("mise.$profile.toml")
  fi
  root=$(pwd -P)
  configs=$("${cmd[@]}" config ls --json) || return 1
  for file in "${files[@]}"; do
    # JSON paths are absolute even when the table output shortens HOME to ~.
    if [[ $configs != *"\"$root/$file\""* && $configs != *"\"$PWD/$file\""* ]]; then
      printf '%s\n' \
        "mise skipped $file in this project. Check: ${cmd[*]} config ls" \
        "Check trust with ${cmd[*]} trust --show. After reviewing the project, run: mise trust ./$file" \
        'If still skipped, check mise settings get ignored_config_paths and override_config_filenames.' >&2
      return 1
    fi
  done
  "${cmd[@]}" install --locked "$tool" >&2
}
