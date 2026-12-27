#!/usr/bin/env bash
# Desktop entries that packages ship for technical tools: the tools stay
# (commands, or a page of Settings), but without an icon in the app grid and
# on the Settings Apps page. Used by mkosi.postinst for the system and by
# tools/ext/mkext.sh for the extensions. tools/ci/desktop.sh fails when an
# entry outside its list shows up in the app grid.
#
#   htop, vim                terminal programs (module tools)
#   lstopo                   hwloc, pulled in by other packages
#   vkcube, vkcubepp         vulkan-tools (vulkaninfo stays)
#   qv4l2, qvidcap           v4l-utils (Qt test tools)
#   cups                     CUPS's web page (printing: Settings > Printers)
#
# Usage: tools/hide-apps.sh <root>
set -euo pipefail
root=${1:?usage: hide-apps.sh <root>}
for app in htop vim lstopo vkcube vkcubepp qv4l2 qvidcap cups; do
    f=$root/usr/share/applications/$app.desktop
    test -f "$f" || continue
    # NoDisplay=true in the [Desktop Entry] group, whatever it said before.
    sed -i -e '/^NoDisplay=/d' -e '0,/^\[Desktop Entry\]/s//[Desktop Entry]\nNoDisplay=true/' "$f"
done
