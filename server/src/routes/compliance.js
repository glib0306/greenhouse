'use strict';
/**
 * ISO 9001 compliance: documented information (7.5), internal audits (9.2), management review (9.3),
 * risks & opportunities (6.1) and quality objectives (6.2).
 * Integrated with the quality module: nonconformity findings raise NCRs and CAPAs there, and objectives are
 * measured live from MES, CPS and ERP data.
 */
const { Router, bad, notFound, conflict } = require('../lib/http');
const { requirePerm, audit, can } = require('../lib/auth');
const { mount, pick, coerce } = require('../lib/resource');
const { nextDocNo, insertRow, updateRow } = require('../lib/erp');
const qms = require('../lib/qms');
const db = require('../db');

const r = new Router();
const S = function (o) { return Object.assign({ type: 'string' }, o || {}); };
const I = function (o) { return Object.assign({ type: 'int' }, o || {}); };
const N = function (o) { return Object.assign({ type: 'number' }, o || {}); };
const D = function (o) { return Object.assign({ type: 'date' }, o || {}); };
const E = function (values, o) { return Object.assign({ type: 'enum', values: values }, o || {}); };
const year = function () { return new Date().getFullYear(); };
const q = function (c) { return c.query.bind(c); };
const scale = function (name, v) { if (v === null || v === undefined) return; if (v < 1 || v > 5) throw bad(name + ' must be between 1 and 5', { field: name }); };

const DOC_TYPES = ['manual', 'policy', 'procedure', 'work_instruction', 'form', 'record', 'external'];
const FINDING_TYPES = ['major_nc', 'minor_nc', 'observation', 'opportunity'];
const NC = ['major_nc', 'minor_nc'];

r.get('/compliance/metrics', requirePerm('compliance:read'), async function () {
  return Object.keys(qms.METRICS).map(function (k) { return Object.assign({ key: k }, qms.METRICS[k]); });
});

/* ============================ 7.5 Documented information ============================ */
const DOC_SELECT = 'SELECT t.*, e.name AS owner_name, (SELECT v.revision FROM qms_document_revisions v WHERE v.document_id=t.id AND v.status=\'draft\' LIMIT 1) AS draft_revision, ' +
  "(t.status='approved' AND t.next_review < CURDATE()) AS review_overdue FROM qms_documents t LEFT JOIN employees e ON e.id=t.owner_id";
mount(r, '/qms-documents', {
  table: 'qms_documents', perm: 'compliance', readonly: true, search: ['t.doc_no', 't.title', 't.title_zh'], filters: { doc_type: 't.doc_type', status: 't.status' }, order: 't.doc_no', select: DOC_SELECT, fields: {}
});

const DOC_FIELDS = { doc_no: S({ required: true, max: 40 }), title: S({ required: true, max: 200 }), title_zh: S({ max: 200 }), doc_type: E(DOC_TYPES, { required: true }), clause: S({ max: 40 }), owner_id: I(), review_months: I({ min: 1 }) };
const docFields = { fields: DOC_FIELDS };
const nextReviewDate = function (from, months) { const d = new Date(String(from).slice(0, 10) + 'T00:00:00'); d.setMonth(d.getMonth() + Number(months || 12)); return db.formatDate(d).slice(0, 10); };

async function loadDoc(c, id) {
  const d = (await c.query('SELECT * FROM qms_documents WHERE id=? FOR UPDATE', [id]))[0];
  if (!d) throw notFound('Document not found');
  return d;
}
async function draftOf(c, id) { return (await c.query("SELECT * FROM qms_document_revisions WHERE document_id=? AND status='draft' FOR UPDATE", [id]))[0] || null; }

r.get('/compliance/documents/:id', requirePerm('compliance:read'), async function (req) {
  const d = await db.one(DOC_SELECT + ' WHERE t.id=?', [req.params.id]);
  if (!d) throw notFound();
  d.revisions = await db.query('SELECT v.*, pu.display_name AS prepared_by_name, au.display_name AS approved_by_name FROM qms_document_revisions v LEFT JOIN users pu ON pu.id=v.prepared_by LEFT JOIN users au ON au.id=v.approved_by WHERE v.document_id=? ORDER BY v.revision DESC', [d.id]);
  return d;
});

/** New controlled document: starts as draft revision 1 until approved. */
r.post('/compliance/documents', requirePerm('compliance:write'), async function (req) {
  const b = req.body || {};
  const d = pick(docFields, b, true);
  const content = String(b.content || '');
  if (content.length > 200000) throw bad('content is too long', { field: 'content' });
  return db.transaction(async function (c) {
    if ((await c.query('SELECT id FROM qms_documents WHERE doc_no=?', [d.doc_no])).length) throw conflict('Document number ' + d.doc_no + ' already exists');
    const ins = await insertRow(q(c), 'qms_documents', Object.assign({ status: 'draft', current_revision: 0, review_months: 12, created_by: req.user.id }, d));
    await insertRow(q(c), 'qms_document_revisions', { document_id: ins.insertId, revision: 1, content: content, change_summary: String(b.change_summary || 'First issue').slice(0, 255), status: 'draft', prepared_by: req.user.id });
    await audit(req, 'create', 'qms_documents', ins.insertId, { doc_no: d.doc_no });
    return { id: ins.insertId, doc_no: d.doc_no, status: 'draft' };
  });
});

r.put('/compliance/documents/:id', requirePerm('compliance:write'), async function (req) {
  const d = pick(docFields, req.body || {}, false);
  return db.transaction(async function (c) {
    const doc = await loadDoc(c, req.params.id);
    if (doc.status === 'obsolete') throw conflict('An obsolete document cannot be changed');
    if (d.doc_no && d.doc_no !== doc.doc_no) {
      if (doc.current_revision > 0) throw conflict('The number of an issued document cannot change');
      if ((await c.query('SELECT id FROM qms_documents WHERE doc_no=? AND id<>?', [d.doc_no, doc.id])).length) throw conflict('Document number ' + d.doc_no + ' already exists');
    }
    if (!Object.keys(d).length) throw bad('No valid fields to update');
    await updateRow(q(c), 'qms_documents', doc.id, d);
    await audit(req, 'update', 'qms_documents', doc.id, d);
    return { id: doc.id };
  });
});

r.put('/compliance/documents/:id/draft', requirePerm('compliance:write'), async function (req) {
  const b = req.body || {};
  return db.transaction(async function (c) {
    const doc = await loadDoc(c, req.params.id);
    const dr = await draftOf(c, doc.id);
    if (!dr) throw conflict('There is no draft revision to edit - start a revision first');
    const content = b.content === undefined ? dr.content : String(b.content || '');
    if (content.length > 200000) throw bad('content is too long', { field: 'content' });
    await c.query('UPDATE qms_document_revisions SET content=?, change_summary=?, prepared_by=?, prepared_at=NOW() WHERE id=?', [content, b.change_summary === undefined ? dr.change_summary : String(b.change_summary || '').slice(0, 255), req.user.id, dr.id]);
    await audit(req, 'update', 'qms_document_revisions', dr.id, { doc_no: doc.doc_no, revision: dr.revision });
    return { id: doc.id, revision: dr.revision };
  });
});

/** Start the next revision of an issued document, copied from the current approved text. */
r.post('/compliance/documents/:id/revise', requirePerm('compliance:write'), async function (req) {
  const b = req.body || {};
  return db.transaction(async function (c) {
    const doc = await loadDoc(c, req.params.id);
    if (doc.status === 'obsolete') throw conflict('An obsolete document cannot be revised');
    if (await draftOf(c, doc.id)) throw conflict('A draft revision is already open');
    const cur = (await c.query("SELECT content FROM qms_document_revisions WHERE document_id=? AND status='approved' ORDER BY revision DESC LIMIT 1", [doc.id]))[0];
    const max = (await c.query('SELECT IFNULL(MAX(revision),0) AS m FROM qms_document_revisions WHERE document_id=?', [doc.id]))[0].m;
    const rev = Number(max) + 1;
    await insertRow(q(c), 'qms_document_revisions', { document_id: doc.id, revision: rev, content: cur ? cur.content : '', change_summary: String(b.change_summary || '').slice(0, 255) || null, status: 'draft', prepared_by: req.user.id });
    await audit(req, 'revise', 'qms_documents', doc.id, { doc_no: doc.doc_no, revision: rev });
    return { id: doc.id, revision: rev, status: 'draft' };
  });
});

/**
 * Approve the draft (ISO 9001 7.5.2 b/7.5.3: review and approval, version control). The approver must not be
 * the author, unless they are a system administrator. The previous issue becomes superseded.
 */
r.post('/compliance/documents/:id/approve', requirePerm('compliance:approve'), async function (req) {
  return db.transaction(async function (c) {
    const doc = await loadDoc(c, req.params.id);
    if (doc.status === 'obsolete') throw conflict('An obsolete document cannot be approved');
    const dr = await draftOf(c, doc.id);
    if (!dr) throw conflict('There is no draft revision to approve');
    if (!String(dr.content || '').trim()) throw conflict('The draft has no content');
    if (dr.prepared_by === req.user.id && (req.user.permissions || []).indexOf('*') < 0) throw conflict('ISO 9001 7.5.2: the draft must be approved by someone other than its author');
    const today = db.today();
    await c.query("UPDATE qms_document_revisions SET status='superseded' WHERE document_id=? AND status='approved'", [doc.id]);
    await c.query("UPDATE qms_document_revisions SET status='approved', approved_by=?, approved_at=NOW() WHERE id=?", [req.user.id, dr.id]);
    const nextReview = nextReviewDate(today, doc.review_months);
    await updateRow(q(c), 'qms_documents', doc.id, { status: 'approved', current_revision: dr.revision, effective_date: today, last_reviewed: today, next_review: nextReview });
    await audit(req, 'approve', 'qms_documents', doc.id, { doc_no: doc.doc_no, revision: dr.revision });
    return { id: doc.id, status: 'approved', revision: dr.revision, next_review: nextReview };
  });
});

/** Periodic review confirming the document is still suitable without change: resets the review date. */
r.post('/compliance/documents/:id/reviewed', requirePerm('compliance:write'), async function (req) {
  return db.transaction(async function (c) {
    const doc = await loadDoc(c, req.params.id);
    if (doc.status !== 'approved') throw conflict('Only an issued document can be reviewed');
    const today = db.today();
    const nextReview = nextReviewDate(today, doc.review_months);
    await updateRow(q(c), 'qms_documents', doc.id, { last_reviewed: today, next_review: nextReview });
    await audit(req, 'review', 'qms_documents', doc.id, { doc_no: doc.doc_no, revision: doc.current_revision, note: String((req.body || {}).note || '').slice(0, 500) || undefined });
    return { id: doc.id, last_reviewed: today, next_review: nextReview };
  });
});

/** Withdraw a document from use (7.5.3.2 d: prevent unintended use of obsolete information). */
r.post('/compliance/documents/:id/obsolete', requirePerm('compliance:approve'), async function (req) {
  return db.transaction(async function (c) {
    const doc = await loadDoc(c, req.params.id);
    if (doc.status === 'obsolete') throw conflict('Already obsolete');
    if (doc.current_revision === 0) throw conflict('A document that was never issued can be deleted instead');
    await c.query("DELETE FROM qms_document_revisions WHERE document_id=? AND status='draft'", [doc.id]);
    await updateRow(q(c), 'qms_documents', doc.id, { status: 'obsolete', next_review: null });
    await audit(req, 'obsolete', 'qms_documents', doc.id, { doc_no: doc.doc_no });
    return { id: doc.id, status: 'obsolete' };
  });
});

r.del('/compliance/documents/:id', requirePerm('compliance:delete'), async function (req) {
  return db.transaction(async function (c) {
    const doc = await loadDoc(c, req.params.id);
    if (doc.current_revision > 0) throw conflict('An issued document is a record and cannot be deleted - make it obsolete instead');
    await c.query('DELETE FROM qms_documents WHERE id=?', [doc.id]);
    await audit(req, 'delete', 'qms_documents', doc.id, { doc_no: doc.doc_no });
    return { ok: true };
  });
});

/* ============================ 9.2 Internal audit ============================ */
mount(r, '/qms-audits', {
  table: 'qms_audits', perm: 'compliance', search: ['t.audit_no', 't.title', 't.scope', 't.auditee'], filters: { status: 't.status', year: 'YEAR(t.planned_date)' }, order: 't.planned_date DESC, t.id DESC',
  select: "SELECT t.*, d.name AS department_name, d.name_zh AS department_name_zh, e.name AS lead_auditor_name, (t.status IN ('planned','in_progress') AND t.planned_date < CURDATE()) AS overdue, " +
    "(SELECT COUNT(*) FROM qms_audit_findings f WHERE f.audit_id=t.id) AS findings, (SELECT COUNT(*) FROM qms_audit_findings f WHERE f.audit_id=t.id AND f.status='open' AND f.finding_type IN ('major_nc','minor_nc')) AS open_nc " +
    'FROM qms_audits t LEFT JOIN departments d ON d.id=t.department_id LEFT JOIN employees e ON e.id=t.lead_auditor_id',
  fields: { title: S({ required: true, max: 200 }), scope: S({ max: 500 }), clauses: S({ max: 120 }), department_id: I(), lead_auditor_id: I(), auditee: S({ max: 150 }), planned_date: D({ required: true }), actual_date: D(), status: E(['planned', 'in_progress', 'completed', 'cancelled']), conclusion: S({ max: 1000 }) },
  beforeSave: async function (d, req, ex) {
    const v = function (k) { return d[k] !== undefined ? d[k] : ex ? ex[k] : null; };
    if (ex && ex.status === 'completed' && (d.status === undefined || d.status === 'completed') && Object.keys(d).some(function (k) { return k !== 'conclusion' && d[k] !== ex[k]; })) throw conflict('A completed audit is a record; only its conclusion can be edited');
    // 9.2.2 c: auditors must be objective and impartial - they do not audit their own area.
    if (v('lead_auditor_id') && v('department_id')) {
      const aud = await db.one('SELECT department_id FROM employees WHERE id=?', [v('lead_auditor_id')]);
      if (aud && aud.department_id && Number(aud.department_id) === Number(v('department_id'))) throw conflict('ISO 9001 9.2.2: the lead auditor cannot audit their own department');
    }
    if (v('status') === 'completed') {
      if (!v('actual_date')) d.actual_date = db.today();
      if (!String(v('conclusion') || '').trim()) throw bad('Enter the audit conclusion to complete the audit', { field: 'conclusion' });
    }
    if (!ex) d.audit_no = await nextDocNo(db.query, 'qms_audits', 'audit_no', 'IA-' + String(d.planned_date).slice(0, 4) + '-');
  }
});

mount(r, '/qms-audit-findings', {
  table: 'qms_audit_findings', perm: 'compliance', filters: { audit_id: 't.audit_id', status: 't.status', finding_type: 't.finding_type' }, order: 't.id',
  select: "SELECT t.*, a.audit_no, n.ncr_no, n.status AS ncr_status, (SELECT COUNT(*) FROM capas c WHERE c.ncr_id=t.ncr_id) AS capas, (SELECT COUNT(*) FROM capas c WHERE c.ncr_id=t.ncr_id AND c.status<>'completed') AS capas_open " +
    'FROM qms_audit_findings t JOIN qms_audits a ON a.id=t.audit_id LEFT JOIN ncrs n ON n.id=t.ncr_id',
  fields: { audit_id: I({ required: true }), clause: S({ max: 40 }), finding_type: E(FINDING_TYPES, { required: true }), description: S({ required: true, max: 500 }), evidence: S({ max: 500 }), status: E(['open', 'closed']) },
  beforeSave: async function (d, req, ex) {
    const auditId = d.audit_id !== undefined ? d.audit_id : ex.audit_id;
    const a = await db.one('SELECT * FROM qms_audits WHERE id=?', [auditId]);
    if (!a) throw bad('Audit not found', { field: 'audit_id' });
    if (a.status === 'cancelled') throw conflict('The audit was cancelled');
    if (ex && d.audit_id !== undefined && Number(d.audit_id) !== Number(ex.audit_id)) throw conflict('A finding cannot move to another audit');
    const type = d.finding_type || (ex && ex.finding_type);
    if (ex && ex.ncr_id && d.finding_type && NC.indexOf(d.finding_type) < 0) throw conflict('This finding already has an NCR; it stays a nonconformity');
    if (d.status === 'closed' && (!ex || ex.status !== 'closed')) {
      // 10.2.1: a nonconformity closes only after its corrective action is complete.
      if (NC.indexOf(type) >= 0) {
        const ncrId = ex && ex.ncr_id;
        if (!ncrId) throw conflict('Raise a CAPA for this nonconformity before closing it');
        const capa = await db.one("SELECT COUNT(*) AS n, SUM(status<>'completed') AS open FROM capas WHERE ncr_id=?", [ncrId]);
        if (!Number(capa.n) || Number(capa.open)) throw conflict('Complete the corrective actions (CAPA) before closing this finding');
        await db.query("UPDATE ncrs SET status='closed', closed_at=NOW() WHERE id=? AND status<>'closed'", [ncrId]);
      }
      d.closed_at = db.now();
    }
    if (d.status === 'open') d.closed_at = null;
    if (!ex) {
      const n = await db.one('SELECT COUNT(*) AS n FROM qms_audit_findings WHERE audit_id=?', [auditId]);
      d.finding_no = a.audit_no + '-F' + String(Number(n.n) + 1).padStart(2, '0');
      d.status = d.status || 'open';
    }
  }
});

/** A nonconformity finding raises an NCR and its corrective action in the quality module (ISO 9001 10.2). */
r.post('/compliance/findings/:id/capa', requirePerm('compliance:write'), async function (req) {
  const b = req.body || {};
  if (!String(b.description || '').trim()) throw bad('Describe the corrective action', { field: 'description' });
  if (!can(req.user, 'quality:write')) throw conflict('Raising a CAPA also needs the quality:write permission');
  const due = b.due_date ? coerce('due_date', { type: 'date' }, b.due_date) : null;
  const ownerId = b.owner_id ? coerce('owner_id', { type: 'int' }, b.owner_id) : null;
  return db.transaction(async function (c) {
    const f = (await c.query('SELECT f.*, a.audit_no FROM qms_audit_findings f JOIN qms_audits a ON a.id=f.audit_id WHERE f.id=? FOR UPDATE', [req.params.id]))[0];
    if (!f) throw notFound('Finding not found');
    if (NC.indexOf(f.finding_type) < 0) throw conflict('Only nonconformities need corrective action');
    if (f.status === 'closed') throw conflict('The finding is closed');
    let ncrId = f.ncr_id, ncrNo = null;
    if (!ncrId) {
      ncrNo = await nextDocNo(q(c), 'ncrs', 'ncr_no', 'NCR-');
      const n = await insertRow(q(c), 'ncrs', { ncr_no: ncrNo, description: ('Audit ' + f.finding_no + (f.clause ? ' (clause ' + f.clause + ')' : '') + ': ' + f.description).slice(0, 255), severity: f.finding_type === 'major_nc' ? 'major' : 'minor', status: 'open' });
      ncrId = n.insertId;
      await c.query('UPDATE qms_audit_findings SET ncr_id=? WHERE id=?', [ncrId, f.id]);
    } else { ncrNo = (await c.query('SELECT ncr_no FROM ncrs WHERE id=?', [ncrId]))[0].ncr_no; }
    const capaNo = await nextDocNo(q(c), 'capas', 'capa_no', 'CAPA-');
    const cp = await insertRow(q(c), 'capas', { capa_no: capaNo, ncr_id: ncrId, action_type: 'corrective', description: String(b.description).slice(0, 255), owner_id: ownerId, due_date: due, status: 'open' });
    await audit(req, 'raise_capa', 'qms_audit_findings', f.id, { ncr_no: ncrNo, capa_no: capaNo });
    return { id: cp.insertId, ncr_id: ncrId, ncr_no: ncrNo, capa_no: capaNo };
  });
});

/* ============================ 9.3 Management review ============================ */
mount(r, '/qms-reviews', {
  table: 'qms_reviews', perm: 'compliance', filters: { status: 't.status' }, order: 't.review_date DESC',
  select: "SELECT t.id, t.review_no, t.review_date, t.chair_id, t.attendees, t.status, t.minutes, t.held_at, t.created_at, e.name AS chair_name, (SELECT COUNT(*) FROM qms_actions a WHERE a.source_type='review' AND a.source_id=t.id) AS actions, " +
    "(SELECT COUNT(*) FROM qms_actions a WHERE a.source_type='review' AND a.source_id=t.id AND a.status='open') AS actions_open FROM qms_reviews t LEFT JOIN employees e ON e.id=t.chair_id",
  fields: { review_date: D({ required: true }), chair_id: I(), attendees: S({ max: 500 }), minutes: S({ max: 20000 }) },
  beforeSave: async function (d, req, ex) {
    if (ex && ex.status === 'held') throw conflict('A held management review is a record and cannot be changed');
    if (!ex) { d.review_no = await nextDocNo(db.query, 'qms_reviews', 'review_no', 'MR-' + String(d.review_date).slice(0, 4) + '-'); d.status = 'planned'; }
  }
});

/** Review period: from the day after the previous held review (or 12 months back) to the review date. */
async function reviewPeriod(rv) {
  const prev = await db.one("SELECT MAX(review_date) AS d FROM qms_reviews WHERE status='held' AND review_date < ? AND id<>?", [rv.review_date, rv.id]);
  const to = String(rv.review_date) < db.today() ? String(rv.review_date) : db.today();
  return { from: prev && prev.d ? qms.addDays(prev.d, 1) : qms.addDays(to, -365), to: to };
}

r.get('/compliance/reviews/:id/inputs', requirePerm('compliance:read'), async function (req) {
  const rv = await db.one('SELECT * FROM qms_reviews WHERE id=?', [req.params.id]);
  if (!rv) throw notFound();
  if (rv.status === 'held' && rv.inputs_json) return Object.assign({ recorded: true }, JSON.parse(rv.inputs_json));
  const p = await reviewPeriod(rv);
  return Object.assign({ recorded: false }, await qms.reviewInputs(db.query, p.from, p.to));
});

/** Hold the review: the inputs are frozen into the record together with the minutes (outputs, 9.3.3). */
r.post('/compliance/reviews/:id/hold', requirePerm('compliance:write'), async function (req) {
  const b = req.body || {};
  const minutes = String(b.minutes || '').trim();
  if (!minutes) throw bad('Record the minutes: decisions on improvement, changes to the QMS and resource needs (9.3.3)', { field: 'minutes' });
  if (minutes.length > 20000) throw bad('minutes are too long', { field: 'minutes' });
  const rv = await db.one('SELECT * FROM qms_reviews WHERE id=?', [req.params.id]);
  if (!rv) throw notFound();
  if (rv.status === 'held') throw conflict('This review was already held');
  if (String(rv.review_date) > db.today()) throw conflict('The review date is in the future');
  const p = await reviewPeriod(rv);
  const inputs = await qms.reviewInputs(db.query, p.from, p.to);
  await updateRow(db.query, 'qms_reviews', rv.id, { status: 'held', held_at: db.now(), minutes: minutes, attendees: b.attendees !== undefined ? String(b.attendees || '').slice(0, 500) : rv.attendees, inputs_json: JSON.stringify(inputs) });
  await audit(req, 'hold', 'qms_reviews', rv.id, { review_no: rv.review_no });
  return { id: rv.id, status: 'held' };
});

r.del('/compliance/reviews/:id', requirePerm('compliance:delete'), async function (req) {
  const rv = await db.one('SELECT * FROM qms_reviews WHERE id=?', [req.params.id]);
  if (!rv) throw notFound();
  if (rv.status === 'held') throw conflict('A held management review is a record and cannot be deleted');
  await db.query('DELETE FROM qms_reviews WHERE id=?', [rv.id]);
  await audit(req, 'delete', 'qms_reviews', rv.id, { review_no: rv.review_no });
  return { ok: true };
});

/* ============================ Actions (from reviews and risks) ============================ */
mount(r, '/qms-actions', {
  table: 'qms_actions', perm: 'compliance', filters: { source_type: 't.source_type', source_id: 't.source_id', status: 't.status', owner_id: 't.owner_id' }, order: "t.status='completed', t.due_date IS NULL, t.due_date, t.id",
  select: "SELECT t.*, e.name AS owner_name, (t.status='open' AND t.due_date < CURDATE()) AS overdue, CASE t.source_type WHEN 'review' THEN (SELECT review_no FROM qms_reviews WHERE id=t.source_id) WHEN 'risk' THEN (SELECT risk_no FROM qms_risks WHERE id=t.source_id) END AS source_no " +
    'FROM qms_actions t LEFT JOIN employees e ON e.id=t.owner_id',
  fields: { source_type: E(['review', 'risk'], { required: true }), source_id: I({ required: true }), description: S({ required: true, max: 500 }), owner_id: I(), due_date: D(), status: E(['open', 'completed']) },
  beforeSave: async function (d, req, ex) {
    const type = d.source_type || ex.source_type, id = d.source_id || ex.source_id;
    if (ex && ((d.source_type && d.source_type !== ex.source_type) || (d.source_id && Number(d.source_id) !== Number(ex.source_id)))) throw conflict('An action cannot move to another source');
    if (!ex) {
      const src = type === 'review' ? await db.one('SELECT status FROM qms_reviews WHERE id=?', [id]) : await db.one('SELECT status FROM qms_risks WHERE id=?', [id]);
      if (!src) throw bad('Source not found', { field: 'source_id' });
      if (type === 'review' && src.status !== 'held') throw conflict('Actions are decided when the review is held');
      d.action_no = await nextDocNo(db.query, 'qms_actions', 'action_no', 'ACT-' + year() + '-');
      d.status = d.status || 'open';
    }
    if (d.status === 'completed' && (!ex || ex.status !== 'completed')) d.completed_at = db.now();
    if (d.status === 'open') d.completed_at = null;
  }
});

/* ============================ 6.1 Risks and opportunities ============================ */
mount(r, '/qms-risks', {
  table: 'qms_risks', perm: 'compliance', search: ['t.risk_no', 't.title', 't.process'], filters: { kind: 't.kind', status: 't.status' },
  sortable: { score: 't.likelihood*t.impact', risk_no: 't.risk_no', review_date: 't.review_date' }, order: "t.status='closed', t.likelihood*t.impact DESC, t.risk_no",
  select: 'SELECT t.*, e.name AS owner_name, t.likelihood*t.impact AS score, t.residual_likelihood*t.residual_impact AS residual_score, ' +
    "CASE WHEN t.likelihood*t.impact >= 15 THEN 'high' WHEN t.likelihood*t.impact >= 8 THEN 'medium' ELSE 'low' END AS level, (t.status<>'closed' AND t.review_date < CURDATE()) AS review_overdue, " +
    "(SELECT COUNT(*) FROM qms_actions a WHERE a.source_type='risk' AND a.source_id=t.id) AS actions, (SELECT COUNT(*) FROM qms_actions a WHERE a.source_type='risk' AND a.source_id=t.id AND a.status='open') AS actions_open " +
    'FROM qms_risks t LEFT JOIN employees e ON e.id=t.owner_id',
  fields: { kind: E(['risk', 'opportunity']), title: S({ required: true, max: 200 }), description: S({ max: 1000 }), process: S({ max: 80 }), clause: S({ max: 40 }), likelihood: I({ required: true }), impact: I({ required: true }), treatment: E(['avoid', 'mitigate', 'transfer', 'accept', 'exploit', 'enhance']), controls: S({ max: 1000 }), residual_likelihood: I(), residual_impact: I(), owner_id: I(), review_date: D(), status: E(['open', 'monitoring', 'closed']) },
  beforeSave: async function (d, req, ex) {
    ['likelihood', 'impact', 'residual_likelihood', 'residual_impact'].forEach(function (k) { scale(k, d[k]); });
    const kind = d.kind || (ex && ex.kind) || 'risk', tr = d.treatment || (ex && ex.treatment);
    if (tr && kind === 'opportunity' && ['avoid', 'transfer'].indexOf(tr) >= 0) throw bad('Treat an opportunity by exploiting, enhancing or accepting it', { field: 'treatment' });
    if (!ex) { d.risk_no = await nextDocNo(db.query, 'qms_risks', 'risk_no', kind === 'opportunity' ? 'OPP-' : 'RSK-'); d.kind = kind; }
  }
});

/* ============================ 6.2 Quality objectives ============================ */
mount(r, '/qms-objectives', {
  table: 'qms_objectives', perm: 'compliance', order: 't.code',
  select: 'SELECT t.*, e.name AS owner_name FROM qms_objectives t LEFT JOIN employees e ON e.id=t.owner_id',
  fields: { code: S({ required: true, max: 40 }), title: S({ required: true, max: 200 }), title_zh: S({ max: 200 }), metric: E(Object.keys(qms.METRICS), { required: true }), target: N({ required: true }), direction: E(['min', 'max']), period: E(['month', 'quarter', 'year']), owner_id: I(), manual_value: N(), status: E(['active', 'retired']) },
  beforeSave: async function (d, req, ex) {
    const metric = d.metric || ex.metric;
    if (!ex && !d.direction) d.direction = qms.METRICS[metric].better === 'down' ? 'max' : 'min';
    if (qms.METRICS[metric].unit === '%' && d.target !== undefined && (d.target < 0 || d.target > 100)) throw bad('A percentage target must be between 0 and 100', { field: 'target' });
    if (d.code && (await db.one('SELECT id FROM qms_objectives WHERE code=? AND id<>?', [d.code, ex ? ex.id : 0]))) throw conflict('Objective code ' + d.code + ' already exists');
  }
});

/** Objectives with live values for their current period and a six-month trend. */
r.get('/compliance/objectives', requirePerm('compliance:read'), async function (req) {
  return { rows: await qms.evaluateObjectives(db.query, { all: req.query.all === '1', trend: true }) };
});

module.exports = { router: r };
