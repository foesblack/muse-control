# Muse Control

Panel lokal untuk mengirim tugas ke Muse OpenCode, Muse Bridge, dan Ray dari satu tempat. Pilih satu atau beberapa tujuan, lihat status pekerjaan, lalu buka hasilnya dari panel.

| Tujuan | Fungsi | Layanan yang perlu berjalan |
| --- | --- | --- |
| Muse OpenCode | Mengirim prompt teks ke pool akun Muse | Relay `muse-opencode` |
| Muse Bridge | Mengirim prompt teks ke antrean VPS | `muse-bridge`, worker Muse, dan 9Router sesuai panduan upstream |
| Ray | Menjalankan pekerjaan hitung kata dengan sampai empat tugas Ray | Ray head dengan Jobs REST API dan worker yang kamu kelola |

Tiga proyek berjalan sebagai layanan terpisah yang diakses lewat API. Repo ini menyatukan pengiriman tugas, antrean lokal, dan tampilan hasil. Ray memakai node yang terdaftar di cluster milikmu. Dukungan menjadikan VM Meta Muse sebagai node Ray belum terverifikasi.

## Coba di Windows

Butuh Node.js 22.13 atau lebih baru. Buka PowerShell di folder repo dan jalankan:

```powershell
npm start
```

Buka [http://127.0.0.1:8734](http://127.0.0.1:8734). Secara default panel memakai mode demo yang berjalan tanpa akun atau VPS. Pilih ketiga tujuan dan kirim tugas untuk mencoba alurnya.

## Buka dari Safari iPhone

1. Sambungkan PC dan iPhone ke Wi-Fi yang sama. Di PowerShell PC, jalankan `ipconfig` dan catat **IPv4 Address** pada adaptor Wi-Fi.
2. Buat `.env` dari `.env.example` jika belum ada. Di `.env`, isi `LAN_HOST` dengan IPv4 PC dan `LAN_PASSWORD` dengan kata sandi unik minimal 12 karakter ASCII tanpa spasi. Jika ingin mencoba dulu tanpa layanan sungguhan, gunakan `DEMO=true`.
3. Jalankan ulang `npm start`. Di Safari iPhone, buka alamat `http://` yang tercetak pada baris **Safari iPhone**, misalnya `http://192.168.1.25:8734`. Masukkan nama pengguna `muse` dan kata sandi LAN. Riwayat tugas yang tampil sama dengan panel di PC.

Jika Safari tidak bisa tersambung, periksa apakah Wi-Fi memakai profil **Private** di Windows dan apakah kedua perangkat bisa saling berkomunikasi. Jaringan tamu dapat memisahkan perangkat. Bila Windows Firewall masih memblokir koneksi, jalankan PowerShell sebagai administrator di PC dan ganti alamat contoh dengan IPv4 Wi-Fi PC:

```powershell
New-NetFirewallRule -DisplayName 'Muse Control LAN' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8734 -LocalAddress '192.168.1.25' -RemoteAddress LocalSubnet -Profile Private
```

Jika IP berubah, perbarui `LAN_HOST` dan alamat pada aturan firewall yang kamu buat. Tetap gunakan Wi-Fi yang kamu percayai karena akses LAN memakai HTTP. Kosongkan `LAN_HOST` dan jalankan ulang panel untuk mematikan akses Wi-Fi.

## Kontrol dari Telegram

1. Di iPhone, buka [@BotFather](https://t.me/BotFather), kirim `/newbot`, lalu buat bot khusus Muse Control. Isi `TELEGRAM_BOT_TOKEN` di `.env` pada PC dengan token bot. Simpan token di PC.
2. Buka chat pribadi bot dari akun Telegram kamu dan kirim `/start`. Saat Muse Control berhenti, jalankan `npm run telegram:owner` di folder proyek. Salin nilai `TELEGRAM_OWNER_ID` untuk akunmu ke `.env`. Cocokkan nama akun yang dicetak sebelum memilih ID.
3. Jalankan `npm start`. Di chat bot, ketik `/tugas`, pilih layanan, lalu kirim instruksi. Bot memberi nomor antrean dan mengirim jawaban saat tugas selesai. Hasil panjang dikirim sebagai berkas teks. Gunakan `/status` dan `/hasil ID` untuk membuka hasil lagi.

Jalan pintas tersedia melalui `/relay instruksi`, `/bridge instruksi`, dan `/ray teks`. Jalankan hanya satu instance Muse Control untuk bot ini. Jika Telegram menampilkan HTTP 409, periksa apakah bot masih berjalan di proses lain atau masih dipakai webhook. Gunakan bot baru khusus Muse Control untuk setup paling sederhana.

Bot hanya menerima pesan pribadi dari ID pada `TELEGRAM_OWNER_ID`. Tugas masuk ke antrean yang sama dengan panel web. PC harus menyala dan bisa menghubungi Telegram lewat internet. Kamu bisa memakai data seluler iPhone, serta membiarkan `LAN_HOST` kosong jika memakai Telegram saja. Gunakan `DEMO=true` untuk mencoba alur sebelum menghubungkan layanan sungguhan.

## Hubungkan layanan sungguhan

1. Salin `.env.example` menjadi `.env`. Pastikan `DEMO=false`.
2. Jalankan [muse-opencode](https://github.com/Nbill27/muse-opencode) sesuai README upstream dan masukkan akun Muse yang kamu kelola di konfigurasi relay. Isi `MUSE_RELAY_URL` dengan base URL relay dan `MUSE_RELAY_PARALLEL` sesuai jumlah sesi yang mampu ditangani relay. Pemilihan akun dikelola relay.
3. Siapkan [muse-bridge](https://github.com/pooops15/muse-bridge/blob/main/README.id.md) di VPS sesuai panduan upstream. Isi `BRIDGE_URL` dengan base URL OpenAI-compatible dari 9Router, termasuk akhiran `/v1`. Isi `BRIDGE_MODEL` dengan nama combo yang tampil di 9Router, misalnya `muse`, dan masukkan API key 9Router ke `BRIDGE_TOKEN`. Untuk VPS privat, kamu bisa memakai koneksi privat atau SSH tunnel ke 9Router dan mengisi URL loopback hasil tunnel.
4. Siapkan cluster [Ray](https://github.com/ray-project/ray) dengan fitur Jobs Dashboard. Untuk panel di Windows, cluster bisa berjalan pada Linux atau WSL2. Isi `RAY_URL` dengan alamat dashboard privat, misalnya `http://127.0.0.1:8265` bila dashboard sudah dapat diakses melalui loopback. Jika endpoint memerlukan bearer token, isi `RAY_TOKEN`.
5. Jalankan ulang panel, klik **Cek koneksi**, lalu kirim satu tugas singkat ke setiap layanan. Status terhubung menunjukkan endpoint merespons. Tugas singkat diperlukan untuk memverifikasi login akun Muse, worker VPS, dan penjadwalan Ray.

Secara default panel hanya dapat diakses dari PC. Simpan `.env` lokal dan kelola sesi Muse di relay upstream. Ray Jobs dapat menjalankan kode pada cluster. Gunakan endpoint Ray milikmu melalui jalur privat.

## Antrean dan penyimpanan

Pilih beberapa tujuan untuk menjalankan tugas secara paralel lintas layanan. OpenCode memakai pool akun. Bridge dibatasi satu permintaan aktif dari panel. Job Ray menjalankan preset Python di `ray/word_count.py`; teks input diteruskan sebagai data. Hasil Muse dan Ray tampil sebagai teks.

Tugas tersimpan di SQLite pada folder `data/`. Mode demo dan live memakai basis data masing-masing. Setelah panel restart, tugas yang masih mengantre diteruskan. Panel menandai permintaan Muse yang sedang berjalan sebagai terputus untuk menghindari pengiriman ulang tanpa sengaja. Untuk Ray, panel mencoba melanjutkan pemantauan memakai ID yang sama.

## Pengembangan

```powershell
npm test
```

Tes memeriksa kontrak OpenAI-compatible dan alur Ray melalui server HTTP simulasi. Setup live harus diuji dengan akun dan cluster yang sudah terhubung.

Panel dan adapter ditulis di repo ini. Kode sumber upstream diinstal terpisah dan tetap berada pada proyek pemiliknya.
