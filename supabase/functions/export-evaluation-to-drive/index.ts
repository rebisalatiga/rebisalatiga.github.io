import { createClient } from "npm:@supabase/supabase-js@2";

const ALLOWED_ORIGINS = new Set(["https://rebisalatiga.github.io"]);
const corsHeaders = (origin: string | null) => ({
  "Access-Control-Allow-Origin": origin && ALLOWED_ORIGINS.has(origin) ? origin : "https://rebisalatiga.github.io",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
});
const json = (body: Record<string, unknown>, status: number, origin: string | null) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders(origin), "Content-Type": "application/json" } });
const parseKeys = (name: string): Record<string, string> => {
  try { const value = JSON.parse(Deno.env.get(name) || "{}"); return value && typeof value === "object" ? value : {}; }
  catch { return {}; }
};
const esc = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[ch] || ch));
const slug = (value: unknown) => String(value ?? "laporan").normalize("NFKD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-zA-Z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,70) || "laporan";

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");
  if (origin && !ALLOWED_ORIGINS.has(origin)) return json({ error: "Origin tidak diizinkan." }, 403, origin);
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(origin) });
  if (req.method !== "POST") return json({ error: "Metode tidak diizinkan." }, 405, origin);

  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return json({ error: "Sesi pengguna tidak ditemukan." }, 401, origin);
  const url = Deno.env.get("SUPABASE_URL");
  const publishableKey = parseKeys("SUPABASE_PUBLISHABLE_KEYS").default || Deno.env.get("SUPABASE_ANON_KEY");
  const secretKey = parseKeys("SUPABASE_SECRET_KEYS").default || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const driveUrl = Deno.env.get("SIGAP_DRIVE_WEBAPP_URL");
  const driveToken = Deno.env.get("SIGAP_DRIVE_TOKEN");
  if (!url || !publishableKey || !secretKey) return json({ error: "Konfigurasi Supabase belum lengkap." }, 500, origin);
  if (!driveUrl || !driveToken) return json({ error: "Integrasi Google Drive belum diaktifkan. Admin perlu mengisi SIGAP_DRIVE_WEBAPP_URL dan SIGAP_DRIVE_TOKEN di Supabase Edge Function Secrets." }, 503, origin);

  const auth = createClient(url, publishableKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const admin = createClient(url, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: authData, error: authError } = await auth.auth.getUser(token);
  const caller = authData?.user;
  if (authError || !caller) return json({ error: "Sesi tidak valid. Silakan masuk kembali." }, 401, origin);

  let body: { evaluation_id?: string };
  try { body = await req.json(); } catch { return json({ error: "Format permintaan tidak valid." }, 400, origin); }
  const evaluationId = String(body.evaluation_id || "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(evaluationId)) {
    return json({ error: "ID penilaian tidak valid." }, 400, origin);
  }

  const { data: callerProfile, error: profileError } = await admin.from("profiles").select("account_status").eq("id", caller.id).maybeSingle();
  if (profileError || callerProfile?.account_status !== "active") return json({ error: "Akun pengguna tidak aktif." }, 403, origin);
  const { data: memberships, error: membershipError } = await admin.from("memberships").select("id,role,status,user_id").eq("user_id", caller.id).eq("status", "active");
  if (membershipError) return json({ error: "Gagal memeriksa hak akses pengguna." }, 500, origin);
  const isAdmin = (memberships || []).some(m => m.role === "admin");
  const { data: evaluation, error: evaluationError } = await admin.from("evaluations").select("*").eq("id", evaluationId).maybeSingle();
  if (evaluationError || !evaluation) return json({ error: "Penilaian tidak ditemukan." }, 404, origin);
  if (!["submitted","reviewed"].includes(evaluation.status)) return json({ error: "Hanya penilaian yang sudah dikirim yang dapat diekspor." }, 400, origin);
  const { data: evaluatorMembership, error: evaluatorError } = await admin.from("memberships").select("id,user_id").eq("id", evaluation.evaluator_membership_id).maybeSingle();
  if (evaluatorError || (!isAdmin && evaluatorMembership?.user_id !== caller.id)) return json({ error: "Anda tidak berwenang mengekspor penilaian ini." }, 403, origin);

  const { data: period } = await admin.from("evaluation_periods").select("id,name").eq("id", evaluation.period_id).maybeSingle();
  const { data: evaluatorProfile } = await admin.from("profiles").select("full_name").eq("id", evaluatorMembership?.user_id || "").maybeSingle();
  let targetName = "Pengurus", targetUnit = "—", targetPosition = "—";
  if (evaluation.subject_unit_id) {
    const { data: unit } = await admin.from("org_units").select("id,name,parent_id").eq("id", evaluation.subject_unit_id).maybeSingle();
    if (unit) {
      targetName = "Biro " + unit.name; targetPosition = "Penilaian kinerja biro";
      const { data: parent } = await admin.from("org_units").select("name").eq("id", unit.parent_id || "").maybeSingle();
      targetUnit = parent?.name || "—";
    }
  } else if (evaluation.subject_roster_id) {
    const { data: roster } = await admin.from("member_roster").select("full_name,position_title,unit_id").eq("id", evaluation.subject_roster_id).maybeSingle();
    if (roster) {
      targetName = roster.full_name; targetPosition = roster.position_title || "Anggota";
      const { data: unit } = await admin.from("org_units").select("name").eq("id", roster.unit_id).maybeSingle();
      targetUnit = unit?.name || "—";
    }
  } else if (evaluation.subject_membership_id) {
    const { data: targetMembership } = await admin.from("memberships").select("user_id,unit_id,role,position_title").eq("id", evaluation.subject_membership_id).maybeSingle();
    if (targetMembership) {
      const { data: profile } = await admin.from("profiles").select("full_name").eq("id", targetMembership.user_id).maybeSingle();
      const { data: unit } = await admin.from("org_units").select("name").eq("id", targetMembership.unit_id).maybeSingle();
      targetName = profile?.full_name || "Pengurus"; targetPosition = targetMembership.position_title || targetMembership.role || "—"; targetUnit = unit?.name || "—";
    }
  }
  const { data: scoreRows, error: scoreError } = await admin.from("evaluation_scores").select("*").eq("evaluation_id", evaluationId);
  if (scoreError) return json({ error: "Gagal membaca rincian skor penilaian." }, 500, origin);
  const criterionIds = (scoreRows || []).map(s => s.criterion_id);
  const { data: criteria } = criterionIds.length
    ? await admin.from("evaluation_criteria").select("id,name,weight,sort_order").in("id", criterionIds)
    : { data: [] as any[] };
  const criterionMap = new Map((criteria || []).map((c: any) => [c.id,c]));
  const detailed = (scoreRows || []).map(s => ({ ...s, criterion: criterionMap.get(s.criterion_id) })).filter(s => s.criterion).sort((a,b) => Number(a.criterion.sort_order||0)-Number(b.criterion.sort_order||0));
  let totalWeight = 0, weightedScore = 0;
  for (const row of detailed) { const weight = Number(row.criterion.weight || 0); totalWeight += weight; weightedScore += Number(row.score || 0) * weight; }
  const finalScore = totalWeight ? (weightedScore / totalWeight * 20).toFixed(1) : (evaluation.final_score !== null && evaluation.final_score !== undefined ? Number(evaluation.final_score).toFixed(1) : "—");
  if (evaluation.drive_file_url) {
    const { error: cleanupError } = await admin.from("evaluation_scores").delete().eq("evaluation_id", evaluationId);
    if (cleanupError) return json({ error: "File telah ada di Drive, tetapi pembersihan rincian di database belum berhasil. Silakan ulangi ekspor." }, 500, origin);
    await admin.from("evaluations").update({ final_score: finalScore === "—" ? null : Number(finalScore), strengths: null, improvements: null, obstacles: null, recommendations: null }).eq("id", evaluationId);
    return json({ ok: true, file_url: evaluation.drive_file_url, already_exported: true, archived: true }, 200, origin);
  }
  const cycle = evaluation.evaluation_cycle || "monthly";
  const month = evaluation.evaluation_month ? String(evaluation.evaluation_month).slice(0,7) : "";
  const cycleLabel = cycle === "midterm" ? "Tengah Periode" : cycle === "full_period" ? "Seluruh Periode" : "Bulanan " + month;
  const folderPath = slug(period?.name || "Periode") + "/" + (cycle === "monthly" ? "Bulanan/" + month : cycle === "midterm" ? "Tengah Periode" : "Seluruh Periode");
  const fileName = "SIGAP-" + slug(targetName) + "-oleh-" + slug(evaluatorProfile?.full_name || "pengurus") + "-" + slug(cycleLabel) + "-" + evaluationId.slice(0,8) + ".pdf";
  const detailRows = detailed.map(row => "<tr><td>" + esc(row.criterion.name) + "</td><td>" + Number(row.criterion.weight) + "%</td><td>" + Number(row.score) + "/5</td><td>" + esc(row.notes || "—") + "</td></tr>").join("");
  const html = "<!doctype html><html lang='id'><head><meta charset='utf-8'><style>" +
    "body{font:12px Arial,sans-serif;color:#17233f;line-height:1.55;margin:30px}" +
    "h1{font-size:22px;margin:0 0 4px;color:#132044}h2{font-size:15px;margin:24px 0 8px;border-bottom:1px solid #dce1eb;padding-bottom:6px}" +
    ".sub{color:#65718b;margin:0 0 20px}.meta{border:1px solid #dce1eb;border-radius:8px;padding:14px;margin:18px 0}" +
    ".meta p{margin:4px 0}.score{font-size:19px;font-weight:bold;margin:14px 0}" +
    "table{width:100%;border-collapse:collapse;margin-top:12px}th,td{text-align:left;vertical-align:top;border:1px solid #dce1eb;padding:8px}th{background:#f2f4f8}" +
    ".notes{margin-top:22px;padding-top:10px;border-top:1px solid #dce1eb}.notes p{margin:5px 0}.foot{color:#8790a3;font-size:10px;margin-top:36px}" +
    "</style></head><body><h1>RAPOR PENILAIAN KEPENGURUSAN</h1><p class='sub'>SIGAP PMII FEBI · " + esc(period?.name || "Periode") + "</p>" +
    "<div class='meta'><p><b>Nama:</b> " + esc(targetName) + "</p><p><b>Unit:</b> " + esc(targetUnit) + "</p><p><b>Jabatan:</b> " + esc(targetPosition) + "</p><p><b>Siklus:</b> " + esc(cycleLabel) + "</p><p><b>Penilai:</b> " + esc(evaluatorProfile?.full_name || "Pengurus") + "</p><p><b>Tanggal dikirim:</b> " + esc(evaluation.submitted_at || evaluation.created_at) + "</p></div>" +
    "<p class='score'>Nilai akhir: " + esc(finalScore) + (finalScore === "—" ? "" : " / 100") + "</p>" +
    "<h2>Skor dan alasan tiap indikator</h2><table><thead><tr><th>Indikator</th><th>Bobot</th><th>Skor</th><th>Alasan penilaian</th></tr></thead><tbody>" + detailRows + "</tbody></table>" +
    "<div class='notes'><h2>Catatan evaluasi</h2><p><b>Kekuatan:</b> " + esc(evaluation.strengths || "—") + "</p><p><b>Perlu ditingkatkan:</b> " + esc(evaluation.improvements || "—") + "</p><p><b>Kendala:</b> " + esc(evaluation.obstacles || "—") + "</p><p><b>Rekomendasi:</b> " + esc(evaluation.recommendations || "—") + "</p></div>" +
    "<p class='foot'>Dokumen dihasilkan otomatis melalui SIGAP PMII FEBI. Dokumen ini memuat informasi internal organisasi.</p></body></html>";

  let driveResponse: Response;
  try {
    driveResponse = await fetch(driveUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: driveToken, folder_path: folderPath, file_name: fileName, html }) });
  } catch (error) {
    console.error("Google Drive bridge request failed:", error);
    return json({ error: "Tidak dapat menghubungi penghubung Google Drive." }, 502, origin);
  }
  const drivePayload = await driveResponse.json().catch(() => ({}));
  if (!driveResponse.ok || !drivePayload.ok || !drivePayload.url) {
    console.error("Google Drive bridge rejected export:", drivePayload.error || driveResponse.status);
    return json({ error: drivePayload.error || "Google Drive belum menerima file ekspor." }, 502, origin);
  }
  const exportedAt = new Date().toISOString();
  const { error: updateError } = await admin.from("evaluations").update({
    drive_file_url: drivePayload.url, drive_exported_at: exportedAt,
    final_score: finalScore === "—" ? null : Number(finalScore),
    strengths: null, improvements: null, obstacles: null, recommendations: null
  }).eq("id", evaluationId);
  if (updateError) {
    console.error("Could not record Drive export URL:", updateError.message);
    return json({ error: "File sudah masuk Drive, tetapi tautannya gagal dicatat di SIGAP." }, 500, origin);
  }
  const { error: archiveError } = await admin.from("evaluation_scores").delete().eq("evaluation_id", evaluationId);
  if (archiveError) {
    console.error("Drive export succeeded but scores could not be archived:", archiveError.message);
    return json({ error: "PDF sudah masuk Drive, tetapi pembersihan rincian skor di database belum berhasil. Tekan ekspor ulang untuk menyelesaikan arsip." }, 500, origin);
  }
  return json({ ok: true, file_url: drivePayload.url, file_name: drivePayload.name || fileName, drive_exported_at: exportedAt, archived: true }, 200, origin);
});