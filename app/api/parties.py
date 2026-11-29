"""
Party management API endpoints.
"""

import os

from flask import Blueprint, request, jsonify, Response, session
from app.api.guard import require_admin
from app.services.order_service import build_recap_csv
from app.services.party_service import (
    create_first_party,
    create_party_from_template,
    create_empty_party,
    list_parties,
    delete_party,
    duplicate_party,
    get_party_settings,
    update_party_setting,
)
from app.services.backup_service import (
    export_archive_bytes, list_snapshots, restore_archive_bytes,
    restore_party_db, run_snapshots)
from app.database import templates_db
from app.utils.logger import get_logger

logger = get_logger('api.parties')

parties_bp = Blueprint('parties', __name__)


# ============================================================
# TEMPLATE MANAGEMENT
# ============================================================

@parties_bp.route('/templates', methods=['GET'])
def get_templates():
    """Get all party templates."""
    return jsonify(templates_db.get_all_templates())


@parties_bp.route('/templates', methods=['POST'])
@require_admin
def create_template():
    """Create a new party template."""
    data = request.get_json()
    name = data.get('name', '').strip()
    description = data.get('description', '')

    if not name:
        return jsonify({'error': 'Template name is required'}), 400

    try:
        template_id = templates_db.create_template(name, description)
        return jsonify({'message': 'Template created', 'id': template_id}), 201
    except Exception as e:
        return jsonify({'error': str(e)}), 400


@parties_bp.route('/templates/<int:template_id>', methods=['GET'])
def get_template(template_id):
    """Get a single template."""
    template = templates_db.get_template(template_id)
    if not template:
        return jsonify({'error': 'Template not found'}), 404
    return jsonify(template)


@parties_bp.route('/templates/<int:template_id>', methods=['DELETE'])
@require_admin
def remove_template(template_id):
    """Delete a template."""
    templates_db.delete_template(template_id)
    return jsonify({'message': 'Template deleted'})


@parties_bp.route('/templates/<int:template_id>/products', methods=['POST'])
@require_admin
def add_template_product(template_id):
    """Add a product to a template."""
    data = request.get_json()
    try:
        templates_db.add_template_product(
            template_id,
            name=data['name'],
            price=float(data['price']),
            section=data['section'],
            subsection=data['subsection'],
            sku=data.get('sku'),
            stock=int(data['stock']) if data.get('stock') else None
        )
        return jsonify({'message': 'Product added to template'}), 201
    except Exception as e:
        return jsonify({'error': str(e)}), 400


@parties_bp.route('/templates/<int:template_id>/products', methods=['GET'])
def get_template_products(template_id):
    """Get all products in a template."""
    return jsonify(templates_db.get_template_products(template_id))


@parties_bp.route('/templates/<int:template_id>/settings', methods=['GET'])
def get_template_settings(template_id):
    """Get all settings for a template."""
    return jsonify(templates_db.get_template_settings(template_id))


@parties_bp.route('/templates/<int:template_id>/settings', methods=['POST'])
@require_admin
def set_template_settings(template_id):
    """Set settings for a template."""
    data = request.get_json()
    for key, value in data.items():
        templates_db.set_template_setting(template_id, key, value)
    return jsonify({'message': 'Settings updated'})


# ============================================================
# PARTY MANAGEMENT
# ============================================================

@parties_bp.route('/', methods=['GET'])
def get_parties():
    """List all party databases."""
    return jsonify(list_parties())


@parties_bp.route('/', methods=['POST'])
@require_admin
def create_party():
    """Create a party from a template."""
    data = request.get_json()
    template_id = data.get('template_id')
    party_name = data.get('name', '').strip()

    if not template_id or not party_name:
        return jsonify({'error': 'template_id and name are required'}), 400

    try:
        db_name = create_party_from_template(
            party_name, template_id,
            data.get('start_date'), data.get('end_date')
        )
        return jsonify({
            'message': 'Party created',
            'db_name': db_name,
            'party_name': party_name
        }), 201
    except Exception as e:
        logger.error(f"Error creating party: {e}")
        return jsonify({'error': str(e)}), 400


@parties_bp.route('/create-empty', methods=['POST'])
@require_admin
def create_empty():
    """Create a new party without a template (manual creation)."""
    data = request.get_json()
    party_name = data.get('name', '').strip()
    start_date = data.get('start_date')
    end_date = data.get('end_date')

    if not party_name:
        return jsonify({'error': 'Party name is required'}), 400

    try:
        db_name = create_empty_party(party_name, start_date, end_date)
        return jsonify({
            'message': 'Party created (empty)',
            'db_name': db_name,
            'party_name': party_name
        }), 201
    except Exception as e:
        logger.error(f"Error creating empty party: {e}")
        return jsonify({'error': str(e)}), 400


@parties_bp.route('/<db_name>', methods=['DELETE'])
@require_admin
def remove_party(db_name):
    """Delete a party database."""
    try:
        delete_party(db_name)
        return jsonify({'message': f'Party "{db_name}" deleted'})
    except Exception as e:
        return jsonify({'error': str(e)}), 400


@parties_bp.route('/<db_name>/duplicate', methods=['POST'])
@require_admin
def duplicate(db_name):
    """Duplicate a party."""
    data = request.get_json() or {}
    new_name = data.get('name', '').strip()
    if not new_name:
        return jsonify({'error': 'New party name is required'}), 400

    try:
        actual_db_name = duplicate_party(
            db_name, new_name,
            data.get('start_date'), data.get('end_date')
        )
        return jsonify({'message': 'Party duplicated', 'new_name': actual_db_name})
    except Exception as e:
        return jsonify({'error': str(e)}), 400


@parties_bp.route('/<db_name>/settings', methods=['GET'])
@require_admin
def get_party_settings_route(db_name):
    """Get settings for a party (admin panel only, like the write side)."""
    return jsonify(get_party_settings(db_name))


@parties_bp.route('/<db_name>/settings', methods=['POST'])
@require_admin
def set_party_settings_route(db_name):
    """Update settings for a party."""
    data = request.get_json()
    for key, value in data.items():
        update_party_setting(db_name, key, value)
    return jsonify({'message': 'Settings updated'})


# ============================================================
# TEMPLATE TAG MANAGEMENT
# ============================================================

@parties_bp.route('/templates/<int:template_id>/tags', methods=['GET'])
def get_template_tags_route(template_id):
    """Get all tags defined on a template."""
    return jsonify(templates_db.get_template_tags(template_id))


@parties_bp.route('/templates/<int:template_id>/tags', methods=['POST'])
@require_admin
def add_template_tag_route(template_id):
    """Add a tag definition to a template."""
    data = request.get_json()
    name = data.get('name', '').strip()
    if not name:
        return jsonify({'error': 'Tag name is required'}), 400
    tag_id = templates_db.add_template_tag(
        template_id,
        name=name,
        color=data.get('color', '#3498db'),
        bg_color=data.get('bg_color'),
        text_color=data.get('text_color')
    )
    return jsonify({'message': 'Template tag created', 'id': tag_id}), 201


@parties_bp.route('/templates/<int:template_id>/products/<int:product_id>/tags', methods=['POST'])
@require_admin
def assign_template_product_tag(template_id, product_id):
    """Assign an existing template tag to a template product by tag name."""
    data = request.get_json()
    tag_name = data.get('tag_name', '').strip()
    if not tag_name:
        return jsonify({'error': 'tag_name is required'}), 400
    templates_db.set_template_product_tags(template_id, product_id, [tag_name])
    return jsonify({'message': 'Tag assigned to template product'})


# ============================================================
# SNAPSHOT BACKUPS (disaster recovery)
# ============================================================

@parties_bp.route('/backups', methods=['GET'])
@require_admin
def get_backups():
    """List snapshot backups, newest first (admin panel only)."""
    return jsonify(list_snapshots())


@parties_bp.route('/backups', methods=['POST'])
@require_admin
def take_backup():
    """Trigger a snapshot backup right now (admin only)."""
    try:
        name = run_snapshots()
        return jsonify({'message': 'Snapshot created', 'snapshot': name}), 201
    except ValueError as e:
        return jsonify({'error': str(e)}), 400
    except Exception as e:
        logger.error(f"Snapshot failed: {e}")
        return jsonify({'error': str(e)}), 500


@parties_bp.route('/first-run', methods=['POST'])
def first_run():
    """Create the very first party with chosen PINs (no login yet).

    Safe without auth because it only works when no party database
    exists; once the server is configured the endpoint refuses.
    """
    data = request.get_json(silent=True) or {}
    try:
        db_name = create_first_party(
            data.get('party_name', ''),
            str(data.get('admin_pin', '')),
            data.get('operator_name', ''),
            str(data.get('operator_pin', '')),
            template_id=data.get('template_id') or None,
            start_date=data.get('start_date') or None,
            end_date=data.get('end_date') or None,
        )
    except ValueError as e:
        return jsonify({'error': str(e)}), 400
    except Exception as e:
        logger.error(f"First-run setup failed: {e}")
        return jsonify({'error': str(e)}), 500
    try:
        from app.services.auth_service import log_audit_event
        log_audit_event(db_name, 'party_created',
                        f"First-run party '{data.get('party_name', '')}' created")
    except Exception:
        pass
    return jsonify({'message': 'Party created', 'db_name': db_name}), 201


@parties_bp.route('/diagnostics', methods=['GET'])
@require_admin
def diagnostics():
    """Admin support snapshot: version, data dir, disk, DBs, screens."""
    import shutil
    from app.utils.config import APP_VERSION, DATA_DIR
    from app.utils.events import listener_count
    try:
        free_mb = shutil.disk_usage(DATA_DIR).free // (1024 * 1024)
    except OSError:
        free_mb = -1
    return jsonify({
        'version': APP_VERSION,
        'data_dir': DATA_DIR,
        'disk_free_mb': free_mb,
        'parties': len(list_parties()),
        'snapshots': len(list_snapshots()),
        'connected_screens': listener_count(),
        'db_writable': os.access(DATA_DIR, os.W_OK),
    })


@parties_bp.route('/backup.zip', methods=['GET'])
@require_admin
def export_backup_zip():
    """One ZIP with every party DB, templates and a manifest (admin)."""
    import datetime
    try:
        data = export_archive_bytes()
    except Exception as e:
        logger.error(f"Backup export failed: {e}")
        return jsonify({'error': f'Backup export failed: {e}'}), 500
    stamp = datetime.datetime.now().strftime('%Y%m%d-%H%M')
    return Response(
        data, mimetype='application/zip',
        headers={'Content-Disposition':
                 f'attachment; filename="posziona-backup-{stamp}.zip"'})


@parties_bp.route('/backup.zip/restore', methods=['POST'])
@require_admin
def restore_backup_zip():
    """Replace parties/templates from an uploaded backup ZIP (admin)."""
    upload = request.files.get('file')
    data = upload.read() if upload else request.get_data()
    try:
        result = restore_archive_bytes(data)
    except (ValueError, RuntimeError) as e:
        return jsonify({'error': str(e)}), 400
    except Exception as e:
        logger.error(f"Backup restore failed: {e}")
        return jsonify({'error': f'Backup restore failed: {e}'}), 500
    try:
        from app.services.auth_service import log_audit_event
        log_audit_event(request.args.get('db', 'default'), 'backup_restored',
                        f"Restored {len(result['parties'])} party DB(s)",
                        session.get('operator_id'))
    except Exception:
        pass
    return jsonify({'message': 'Backup restored', **result})


@parties_bp.route('/<db_name>/restore', methods=['POST'])
@require_admin
def restore_party(db_name):
    """Restore a party database from a snapshot (admin only).

    Body: {"snapshot": "<timestamp>"}. Replaces the live DB file, so
    sales recorded after the snapshot are lost — this is the escape
    hatch for corruption/disaster, not routine use.
    """
    data = request.get_json() or {}
    snapshot = data.get('snapshot', '').strip()
    if not snapshot:
        return jsonify({'error': 'snapshot is required'}), 400
    try:
        restore_party_db(db_name, snapshot)
        try:
            from app.services.auth_service import log_audit_event
            log_audit_event(
                db_name, 'party_restored',
                f'Party restored from snapshot {snapshot}', session.get('operator_id'))
        except Exception:
            pass  # audit must never break disaster recovery
        return jsonify({'message': f'Party "{db_name}" restored from {snapshot}'})
    except FileNotFoundError as e:
        return jsonify({'error': str(e)}), 404
    except ValueError as e:
        return jsonify({'error': str(e)}), 400
    except RuntimeError as e:
        # Party still in use (live connections) — operator-fixable, not a 500
        return jsonify({'error': str(e)}), 400
    except Exception as e:
        logger.error(f"Restore failed: {e}")
        return jsonify({'error': str(e)}), 500


# ============================================================
# PARTY RECAP EXPORT
# ============================================================
@parties_bp.route('/<db_name>/recap', methods=['GET'])
@require_admin
def export_party_recap(db_name):
    """Export a party's sales recap as CSV.
    Optional ?date=YYYY-MM-DD for daily filter.

    Admin-only like every other sales figure: anyone on the LAN can reach
    the API, and this CSV carries revenue, per-product totals and the
    operator/guest names of every sale.
    """
    date_filter = request.args.get('date')

    csv_text = build_recap_csv(db_name, date_filter)
    return Response(
        csv_text,
        mimetype='text/csv',
        headers={
            'Content-Disposition': f'attachment; filename="{db_name}-recap.csv"'
        }
    )
