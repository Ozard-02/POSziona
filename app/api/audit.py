"""Audit trail API (admin only).

Every sensitive action already writes to `audit_log` (logins, voids, tab
settlements, cash counts, PIN resets, party operations). This endpoint is
the reading side: recent events with operator names, filters and a CSV
export for the owner's records.
"""
import csv
import io

from flask import Blueprint, Response, jsonify, request

from app.api.guard import require_admin
from app.services.auth_service import list_audit_events

audit_bp = Blueprint('audit', __name__)


def _query_args():
    limit = request.args.get('limit', 200, type=int) or 200
    action = (request.args.get('action') or '').strip()
    date = (request.args.get('date') or '').strip()
    # Keep the date filter shaped like a date; anything else is ignored
    # rather than handed to SQLite as a pattern with wildcards.
    if date and (len(date) != 10 or date[4] != '-' or date[7] != '-'):
        date = ''
    return request.args.get('db', 'default'), limit, action, date


@audit_bp.route('/', methods=['GET'])
@require_admin
def list_events():
    db, limit, action, date = _query_args()
    return jsonify(list_audit_events(db, limit=limit, action=action or None,
                                     date=date or None))


@audit_bp.route('/export', methods=['GET'])
@require_admin
def export_events():
    db, limit, action, date = _query_args()
    rows = list_audit_events(db, limit=max(limit, 1000),
                             action=action or None, date=date or None)
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(['timestamp', 'operator', 'action', 'details'])
    for row in rows:
        writer.writerow([row['timestamp'], row['operator_name'],
                         row['action'], row['details'] or ''])
    return Response(
        out.getvalue(),
        mimetype='text/csv',
        headers={'Content-Disposition': 'attachment; filename=activity.csv'}
    )
