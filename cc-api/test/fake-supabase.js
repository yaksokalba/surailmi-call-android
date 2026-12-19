// 시험용 가짜 Supabase (메모리 표). cc-api 가 쓰는 질의 방식만 흉내냄
const DB = (globalThis.__DB = globalThis.__DB || {});
let seq = 1;
class Q {
  constructor(t) { this.t = t; this.mode = "select"; this.f = []; this.cols = null; this.o = {}; this.ord = []; this.lim = null; this.vals = null; this.retSel = false; }
  select(c, o) { if (this.mode === "select") { this.cols = c; this.o = o || {}; } else this.retSel = true; return this; }
  insert(v) { this.mode = "insert"; this.vals = v; return this; }
  update(v) { this.mode = "update"; this.vals = v; return this; }
  upsert(v, o) { this.mode = "upsert"; this.vals = v; this.up = o || {}; return this; }
  delete() { this.mode = "delete"; return this; }
  eq(c, v) { this.f.push((r) => r[c] === v); return this; }
  neq(c, v) { this.f.push((r) => r[c] !== v); return this; }
  is(c, v) { this.f.push((r) => (r[c] ?? null) === v); return this; }
  not(c, op, v) { this.f.push((r) => (r[c] ?? null) !== v); return this; }
  gt(c, v) { this.f.push((r) => r[c] != null && r[c] > v); return this; }
  gte(c, v) { this.f.push((r) => r[c] != null && r[c] >= v); return this; }
  lt(c, v) { this.f.push((r) => r[c] != null && r[c] < v); return this; }
  lte(c, v) { this.f.push((r) => r[c] != null && r[c] <= v); return this; }
  in(c, a) { this.f.push((r) => a.includes(r[c])); return this; }
  order(c, o) { this.ord.push([c, !(o && o.ascending === false)]); return this; }
  limit(n) { this.lim = n; return this; }
  maybeSingle() { this.one = true; return this; }
  single() { this.one = true; return this; }
  then(res, rej) { try { res(this.run()); } catch (e) { rej ? rej(e) : res({ data: null, error: e }); } }
  run() {
    const tab = (DB[this.t] = DB[this.t] || []);
    const match = (r) => this.f.every((fn) => fn(r));
    if (this.mode === "insert") {
      if (this.t === "cc_deposits" && tab.some((r) => r.id === this.vals.id)) return { data: null, error: { message: "duplicate key" } };
      if (this.t === "pg_events" && tab.some((r) => r.key === this.vals.key)) return { data: null, error: { message: "duplicate key" } };
      if (this.t === "pg_payments" && tab.some((r) => r.id === this.vals.id)) return { data: null, error: { message: "duplicate key" } };
      if (this.t === "cc_nights" && (Array.isArray(this.vals) ? this.vals : [this.vals]).some((v) => tab.some((r) => r.room_id === v.room_id && r.night === v.night)) && globalThis.__nightsUnique) return { data: null, error: { message: "duplicate key" } };
      const rows = (Array.isArray(this.vals) ? this.vals : [this.vals]).map((v) => ({ id: seq++, created_at: new Date().toISOString(), ...v }));
      rows.forEach((r) => tab.push(r));
      return { data: this.one ? rows[0] : rows, error: null };
    }
    if (this.mode === "upsert") {
      const keys = (this.up.onConflict || "id").split(",");
      for (const v of Array.isArray(this.vals) ? this.vals : [this.vals]) {
        const ex = tab.find((r) => keys.every((k) => r[k] === v[k]));
        if (ex) { if (!this.up.ignoreDuplicates) Object.assign(ex, v); } else tab.push({ id: seq++, ...v });
      }
      return { data: null, error: null };
    }
    let rows = tab.filter(match);
    if (this.mode === "update" && globalThis.__failUpdate === this.t) return { data: null, error: { message: "forced failure (test)" } };
    if (this.mode === "update") { rows.forEach((r) => Object.assign(r, this.vals)); return { data: this.retSel ? rows.map((r) => ({ ...r })) : null, error: null }; }
    if (this.mode === "delete") { DB[this.t] = tab.filter((r) => !match(r)); return { data: null, error: null }; }
    for (const [c, asc] of [...this.ord].reverse()) rows = [...rows].sort((a, b) => (a[c] > b[c] ? 1 : a[c] < b[c] ? -1 : 0) * (asc ? 1 : -1));
    if (this.lim != null) rows = rows.slice(0, this.lim);
    if (this.o.head) return { data: null, count: rows.length, error: null };
    const out = rows.map((r) => ({ ...r }));
    if (this.one) return { data: out[0] ?? null, error: null };
    return { data: out, count: out.length, error: null };
  }
}
export const createClient = () => ({ from: (t) => new Q(t) });
