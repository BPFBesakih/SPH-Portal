import {all, one, assert, today} from './db.mjs';
import {grants} from './auth.mjs';

const logbookJoin = ' FROM logbook_entries l LEFT JOIN security_posts p ON p.id=l.post_id';
const logbookDetails = 'SELECT l.*, p.name post_name, e.full_name employee_name';
const employeeJoin = ' JOIN employees e ON e.id=l.employee_id';
const logbookOrder = ' ORDER BY l.occurred_at DESC, l.id DESC';

function logbookScope(db, user) {
  // Use the effective permission grants, including the deployment's built-in roles.
  const permissions = grants(db, user).filter(g => g.code === 'security.logbook.read');
  if (permissions.some(g => g.scope_kind === 'ALL')) return {cte: '', where: '1=1', unitArgs: [], args: [], allowed: true};
  const ids = kind => permissions.filter(g => g.scope_kind === kind).map(g => g.id);
  const marks = values => values.map(() => '?').join(',');
  const units = ids('ASSIGNED_UNITS'), posts = ids('ASSIGNED_POSTS');
  const predicates = [], args = [];
  let cte = '';
  if (units.length) {
    cte = `WITH RECURSIVE visible_units(id, expand_children) AS (
      SELECT org_unit_id, include_descendants FROM user_role_units WHERE user_role_id IN (${marks(units)})
      UNION SELECT u.id, v.expand_children FROM org_units u JOIN visible_units v ON u.parent_id=v.id
      WHERE v.expand_children=1
    ) `;
    predicates.push('coalesce(p.org_unit_id,l.reporting_org_unit_id) IN (SELECT id FROM visible_units)');
  }
  if (posts.length) {
    predicates.push(`l.post_id IN (SELECT post_id FROM user_role_posts WHERE user_role_id IN (${marks(posts)}))`);
    args.push(...posts);
  }
  if (user.employee_id && permissions.some(g => g.scope_kind === 'SELF')) {
    predicates.push('l.employee_id=?');
    args.push(user.employee_id);
  }
  return {cte, unitArgs: units, where: predicates.length ? '(' + predicates.join(' OR ') + ')' : '1=0', args, allowed: permissions.length > 0};
}

function witaBounds(day) {
  const start = Date.parse(day + 'T00:00:00+08:00');
  return [new Date(start).toISOString(), new Date(start + 86400000).toISOString()];
}

export function logbookSummary(db, user, asOf, currentDay = today()) {
  const scope = logbookScope(db, user);
  if (!scope.allowed) return {patrols: 0, patrol_counts: null, logs: []};
  const totals = one(db, scope.cte + `SELECT count(*) AS total,
    count(CASE WHEN l.occurred_at >= ? AND l.occurred_at < ? THEN 1 END) AS today,
    count(CASE WHEN l.occurred_at >= ? AND l.occurred_at < ? THEN 1 END) AS selected` +
    logbookJoin + ' WHERE ' + scope.where + " AND l.activity_type='PATROLI'",
    ...scope.unitArgs,
    ...witaBounds(currentDay), ...witaBounds(asOf),
    ...scope.args);
  const logs = all(db, scope.cte + logbookDetails + logbookJoin + employeeJoin +
    ' WHERE ' + scope.where + logbookOrder + ' LIMIT 5', ...scope.unitArgs, ...scope.args);
  return {patrols: Number(totals.selected), patrol_counts: {today: Number(totals.today), total: Number(totals.total)}, logs};
}

export function listLogbook(db, user, params) {
  const scope = logbookScope(db, user);
  assert(scope.allowed, 'Akses ditolak.', 403);
  let from = logbookJoin + employeeJoin + ' WHERE ' + scope.where;
  const args = [...scope.unitArgs, ...scope.args];
  const search = (params.get('q') || '').toLowerCase();
  assert(search.length <= 200, 'Pencarian terlalu panjang.');
  if (search) {
    from += " AND lower(coalesce(l.activity_notes,'') || ' ' || e.full_name || ' ' || coalesce(p.name,'') || ' ' || coalesce(l.location_name,'')) LIKE ? ESCAPE '!'";
    args.push('%' + search.replace(/[!%_]/g, char => '!' + char) + '%');
  }
  const select = scope.cte + logbookDetails + from + logbookOrder;
  if (!params.has('page')) return {items: all(db, select, ...args)};
  const page = Number(params.get('page'));
  assert(Number.isSafeInteger(page) && page > 0, 'Halaman tidak valid.');
  const total = Number(one(db, scope.cte + 'SELECT count(*) AS n' + from, ...args).n);
  const current = Math.min(page, Math.max(1, Math.ceil(total / 20)));
  return {items: all(db, select + ' LIMIT 20 OFFSET ?', ...args, (current - 1) * 20), total, page: current};
}
