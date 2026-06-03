#!/usr/bin/env bash
# ============================================================================
# run.sh — One command to process all clips and generate events
#
# Usage:
#   chmod +x pipeline/run.sh
#   ./pipeline/run.sh                          # defaults
#   ./pipeline/run.sh --config my_config.json  # custom config
# ============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"

cd "$PROJECT_ROOT"

echo "================================================"
echo "  Purplle Store Intelligence — Pipeline Runner"
echo "================================================"

# Check if config argument provided
if [ "$#" -ge 2 ] && [ "$1" = "--config" ]; then
    CONFIG_FILE="$2"
    echo "Using config: $CONFIG_FILE"
    python -m pipeline.detect multi --config "$CONFIG_FILE"
else
    echo "No config provided. Running single-camera demo..."
    echo ""
    echo "Usage:"
    echo "  $0 --config pipeline/pipeline_config.yaml"
    echo ""
    echo "Config format (YAML):"
    echo '  stores:'
    echo '    - store_id: "STORE_BLR_002"'
    echo '      timezone: "Asia/Kolkata"'
    echo '      cameras:'
    echo '        - camera_id: "CAM_ENTRY_01"'
    echo '          type: "entry"'
    echo '          video: "path/to/video.mp4"'
    echo '          clip_start_time: "2026-03-03T14:00:00+05:30"'
    echo '          is_active: true'
    exit 1
fi

echo ""
echo "✅ Pipeline complete. Events written to data/sample_events.jsonl"
