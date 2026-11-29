# Integrasi Google Drive SIGAP PMII FEBI

Folder tujuan: https://drive.google.com/drive/folders/1X8PS-gXAWTT74rHI6jNufhzENEQ5TxXW

## Cara kerja

Setiap penilaian yang berhasil dikirim akan diproses oleh Edge Function `export-evaluation-to-drive`. Fungsi membuat PDF berisi identitas sasaran, siklus penilaian, nilai akhir, skor dan alasan tiap indikator, serta catatan evaluasi. Google Apps Script menyimpan PDF ke folder tujuan dalam subfolder periode dan siklus.

Contoh struktur:
- `2026-2027/Bulanan/2026-11/`
- `2026-2027/Tengah Periode/`
- `2026-2027/Seluruh Periode/`

Setelah upload PDF berhasil diverifikasi, SIGAP menyimpan ringkasan nilai dan tautan file di database, lalu menghapus baris rincian indikator dan mengosongkan catatan panjang dari database. Detail lengkap tetap tersedia pada PDF di Drive. Ekspor yang belum aktif bisa dicoba ulang melalui tombol **Ekspor ke Drive** pada riwayat penilaian.

## Aktivasi satu kali

1. Pastikan akun Google yang dipakai untuk membuat Apps Script memiliki **akses Editor** ke folder Drive tujuan di atas.
2. Buka [script.google.com](https://script.google.com/) dan buat project baru.
3. Ganti isi `Code.gs` dengan kode pada file ini: [Code.gs](./Code.gs).
4. Dari editor Apps Script, pilih fungsi `setupSigapExportToken` lalu klik **Run**. Berikan izin Google Drive ketika diminta. Fungsi membuat token acak dan menampilkannya pada **Execution log**. Jangan letakkan token ini di GitHub atau di kode browser.
5. Buka **Deploy → New deployment → Web app**. Pilih **Execute as: Me** dan **Who has access: Anyone**, lalu deploy dan salin URL Web App yang berakhiran `/exec`. Bila kebijakan Google Workspace melarang akses Anyone, administrator Workspace perlu mengizinkan deployment ini.
6. Buka [Supabase Edge Function Secrets](https://supabase.com/dashboard/project/krqpvnmuchnbpfmijqzh/functions/secrets). Tambahkan dua secret:
   - `SIGAP_DRIVE_WEBAPP_URL` = URL Web App Apps Script yang berakhiran `/exec`
   - `SIGAP_DRIVE_TOKEN` = token yang tampil pada Execution log saat menjalankan `setupSigapExportToken`
7. Simpan secrets. Edge Function sudah aktif; tidak perlu menaruh token di `config.js`, GitHub, atau browser.
8. Buka kembali SIGAP. Kirim satu penilaian uji yang memang diperlukan organisasi. Setelah berhasil, riwayat menampilkan tautan **Buka PDF di Drive**.

## Catatan keamanan dan data

- Apps Script berjalan sebagai akun Google pemilik deployment. Akun tersebut harus bisa membuat file di folder tujuan.
- Endpoint Apps Script hanya menerima permintaan yang membawa token rahasia dari Supabase Edge Function.
- Jangan pernah memasukkan Supabase Secret/Service Role Key ke Apps Script, GitHub, maupun kode frontend.
- Penilaian tidak dihapus sebelum ekspor PDF berhasil. Setelah URL file Drive diterima, SIGAP mempertahankan metadata, skor akhir, status, periode, serta tautan, lalu menghapus rincian skor dan catatan dari database.
- Jika upload Drive gagal, data rinci tetap ada di Supabase sehingga tidak hilang; ekspor bisa diulang setelah konfigurasi diperbaiki.
