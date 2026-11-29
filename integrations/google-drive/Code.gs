const SIGAP_FOLDER_ID = "1X8PS-gXAWTT74rHI6jNufhzENEQ5TxW";
const TOKEN_PROPERTY = "SIGAP_EXPORT_TOKEN";

/**
 * Jalankan sekali dari editor Apps Script.
 * Token disimpan sebagai Script Property; salin nilai di Execution log ke Supabase Edge Function Secret.
 */
function setupSigapExportToken() {
  const props = PropertiesService.getScriptProperties();
  let token = props.getProperty(TOKEN_PROPERTY);
  if (!token) {
    token = Utilities.getUuid().replace(/-/g, "") + Utilities.getUuid().replace(/-/g, "");
    props.setProperty(TOKEN_PROPERTY, token);
  }
  Logger.log("SIGAP_EXPORT_TOKEN=" + token);
}

/** Endpoint yang dipanggil oleh Supabase Edge Function, bukan langsung dari browser. */
function doPost(e) {
  try {
    const payload = JSON.parse((e && e.postData && e.postData.contents) || "{}");
    const expected = PropertiesService.getScriptProperties().getProperty(TOKEN_PROPERTY);
    if (!expected || payload.token !== expected) {
      return jsonResponse_({ ok: false, error: "Token ekspor tidak valid." });
    }

    const fileName = safeFileName_(payload.file_name);
    const html = String(payload.html || "");
    if (!fileName || !html || html.length > 1500000) {
      return jsonResponse_({ ok: false, error: "Nama file atau isi laporan tidak valid." });
    }

    const folder = ensureFolderPath_(String(payload.folder_path || ""));
    const existing = folder.getFilesByName(fileName);
    if (existing.hasNext()) {
      const file = existing.next();
      return jsonResponse_({ ok: true, url: file.getUrl(), id: file.getId(), name: file.getName(), reused: true });
    }

    const blob = HtmlService.createHtmlOutput(html)
      .getBlob()
      .getAs(MimeType.PDF)
      .setName(fileName);
    const file = folder.createFile(blob);
    file.setDescription("Arsip laporan SIGAP PMII FEBI. Dibuat otomatis dari penilaian dan evaluasi kepengurusan.");
    return jsonResponse_({ ok: true, url: file.getUrl(), id: file.getId(), name: file.getName() });
  } catch (error) {
    console.error(error);
    return jsonResponse_({ ok: false, error: String(error && error.message || error) });
  }
}

function doGet() {
  return ContentService.createTextOutput("SIGAP PMII FEBI Drive export bridge aktif.")
    .setMimeType(ContentService.MimeType.TEXT);
}

function ensureFolderPath_(path) {
  let folder = DriveApp.getFolderById(SIGAP_FOLDER_ID);
  const parts = path.split("/").map(s => s.trim()).filter(Boolean).map(s => s.replace(/[\\/:*?"<>|]/g, "-").slice(0, 80));
  parts.forEach(name => {
    const matches = folder.getFoldersByName(name);
    folder = matches.hasNext() ? matches.next() : folder.createFolder(name);
  });
  return folder;
}

function safeFileName_(name) {
  return String(name || "").replace(/[\\/:*?"<>|]/g, "-").trim().slice(0, 180);
}

function jsonResponse_(value) {
  return ContentService.createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}
