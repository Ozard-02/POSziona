"""
Thermal printer API: push preformatted receipt text to ESC/POS device.

The browser builds receipt text (pos.js buildReceipt); these endpoints
only convert + send. Operator login required (paper costs money);
port detection is admin-only.

Per-station printing (one printer per till): the kiosk sends its
`station` id and the job goes to the raw-print bridge on the kiosk's own
IP (see docs/alpine-kiosk.md). The IP is the TCP peer, never client
input, so a kiosk can only print on its own printer.
"""
import re

from flask import Blueprint, request, jsonify

from app.api.guard import require_admin, require_operator

from app.services.printer_service import (
    build_test_ticket, detect_serial, print_config, print_text,
    station_target, DEFAULT_COLS,
)

printer_bp = Blueprint('printer', __name__)

_STATION_RE = re.compile(r'[a-z0-9][a-z0-9_-]{0,31}')


def _station_path(data):
    """Optional per-station target for this request (None = server printer)."""
    station = str((data or {}).get('station') or '').strip().lower()
    if not station:
        return None
    if not _STATION_RE.fullmatch(station):
        raise ValueError('Invalid station name')
    return station_target(request.remote_addr)


@printer_bp.route('/print', methods=['POST'])
@require_operator
def print_receipt():
    """Print client-formatted receipt text on the configured printer."""
    db = request.args.get('db', 'default')
    data = request.get_json() or {}
    try:
        result = print_text(db, data.get('text', ''), cut=data.get('cut'),
                            path_override=_station_path(data))
        return jsonify(result)
    except ValueError as e:
        return jsonify({'error': str(e)}), 400
    except RuntimeError as e:
        return jsonify({'error': str(e)}), 500


@printer_bp.route('/test', methods=['POST'])
@require_operator
def test_print():
    """Print a sample ticket (admin settings 'test print' button).

    With a station id it prints on THAT kiosk's printer, so the test
    button is useful from the till whose printer you are checking.
    """
    db = request.args.get('db', 'default')
    data = request.get_json(silent=True) or {}
    try:
        path_override = _station_path(data)
    except ValueError as e:
        return jsonify({'error': str(e)}), 400
    try:
        cols = print_config(db)[2]
    except ValueError:
        cols = DEFAULT_COLS
    try:
        result = print_text(db, build_test_ticket(cols),
                            path_override=path_override)
        return jsonify(result)
    except ValueError as e:
        return jsonify({'error': str(e)}), 400
    except RuntimeError as e:
        return jsonify({'error': str(e)}), 500


@printer_bp.route('/detect', methods=['POST'])
@require_admin
def detect_printer():
    """Probe a serial path for an answering ESC/POS printer (admin only).

    Body: {"path": "/dev/ttyUSB0"}. Returns {"baud": N} or 400 when
    nothing answers (wrong cable, printer off, brltty holding the port).
    Admin-only like the printer settings it feeds: it opens the given
    path read/write and writes probe bytes to any serial device.
    """
    data = request.get_json() or {}
    path = (data.get('path') or '').strip()
    if not path:
        return jsonify({'error': 'Serial path required'}), 400
    try:
        baud = detect_serial(path)
    except ValueError as e:
        return jsonify({'error': str(e)}), 400
    except RuntimeError as e:
        return jsonify({'error': str(e)}), 500
    if baud is None:
        return jsonify({'error': f'No printer answers on {path}'}), 400
    return jsonify({'baud': baud, 'path': path})

