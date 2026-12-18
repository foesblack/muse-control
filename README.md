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

## Mini App Telegram saat PC mati

Mini App memakai dashboard Muse Control untuk melihat layanan, mengirim tugas, serta membuka antrean dan hasil di dalam Telegram. Jalankan satu instance di host yang selalu menyala dan punya alamat HTTPS. Menu **Buka Panel** dipasang pada chat pemilik. Server memverifikasi tanda tangan Telegram, umur sesi, dan `TELEGRAM_OWNER_ID` untuk setiap permintaan data.

### Deploy ke VPS atau hosting Docker

1. Siapkan VPS atau hosting container yang mendukung aplikasi selalu aktif, akses keluar ke Telegram, dan volume persisten. Gunakan domain atau subdomain khusus seperti `muse.example.com`. Simpan nilai rahasia di pengaturan hosting atau `.env` privat di server. Gunakan token bot yang sudah dibuat dan ID akunmu. Jika belum tahu ID, kirim `/start` ke bot lalu jalankan `npm run telegram:owner` pada host (dengan token di `.env`, saat bot berhenti).
2. Tambahkan konfigurasi ini pada host. Biarkan `DEMO=true` untuk uji awal atau isi endpoint layanan sungguhan sebelum beralih ke `DEMO=false`.

   ```dotenv
   DEMO=true
   TELEGRAM_BOT_TOKEN=token_dari_botfather
   TELEGRAM_OWNER_ID=id_numerik_akunmu
   TELEGRAM_MINI_APP_URL=https://muse.example.com
   MINI_APP_PORT=8080
   ```

3. Build Dockerfile dari repo. Pada VPS dengan reverse proxy berjalan langsung di host, jalankan:

   ```sh
   docker build -t muse-control .
   docker run -d --name muse-control --restart unless-stopped --env-file .env \
     --mount type=volume,src=muse-control-data,dst=/app/data \
     -p 127.0.0.1:8080:8080 muse-control
   ```

   Untuk mencari ID tanpa Node.js di VPS, build image dulu dan jalankan `docker run --rm --env-file .env muse-control node server.mjs --telegram-owner` setelah mengisi token serta mengirim `/start` ke bot.

4. Arahkan HTTPS untuk domain tersebut ke port Mini App (8080 secara default). Untuk Caddy di VPS, contoh Caddyfile berikut mengasumsikan DNS domain sudah mengarah ke VPS:

   ```caddyfile
   muse.example.com {
       reverse_proxy 127.0.0.1:8080
   }
   ```

   Jika hosting sudah menangani HTTPS, gunakan port internal 8080, health check `/healthz`, volume `/app/data`, dan satu replika tanpa sleep. Jangan arahkan trafik publik ke port panel lokal 8734.
5. Buka chat bot dari akun pemilik dan kirim `/start` lagi jika tombol belum terlihat. Ketuk **Buka Panel**, kirim satu tugas demo, lalu buka hasilnya di antrean. Jika sesi berakhir, tutup Mini App dan buka kembali dari bot.

Saat PC mati, hanya layanan yang tersedia dari host akan bisa menerima pekerjaan live. Jalankan Ray dan Bridge/9Router di server atau jaringan privat yang selalu aktif. Muse OpenCode perlu relay di mesin yang selalu menyala dan mendukung setup browser yang didokumentasikan upstream. URL `127.0.0.1` dari container merujuk ke container itu sendiri. Pakai alamat layanan yang dapat dijangkau dari host/container dan periksa status tiap layanan di panel. Dashboard masih dapat dibuka saat salah satu layanan tidak aktif.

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

## Akun Muse dan jobdesk

Buka **Akun Muse** untuk melihat akun, jobdesk, dan status koneksi. Pilih **Buat tugas** pada salah satu akun untuk menetapkannya sebagai tujuan. Di **Antrean** dan **Hasil**, pilih filter akun untuk melihat pekerjaan masing-masing.

Pada Railway, tambahkan variabel `MUSE_ACCOUNTS_JSON` dalam format berikut dan ganti alamat contoh dengan relay yang khusus menangani akun tersebut:

```json
[
  {"id":"riset","name":"Muse Riset","jobdesk":"Riset topik dan periksa sumber","url":"https://riset.example.com/v1","model":"muse-chat","tokenEnv":"MUSE_ACCOUNT_RISET_TOKEN"},
  {"id":"naskah","name":"Muse Naskah","jobdesk":"Tulis dan poles naskah","url":"https://naskah.example.com/v1","model":"muse-chat","tokenEnv":"MUSE_ACCOUNT_NASKAH_TOKEN"}
]
```

Masukkan token relay secara terpisah ke variabel yang dirujuk `tokenEnv`. Jika relay privat memang tidak memakai token, hapus properti `tokenEnv`. Setiap URL, model, dan kredensial harus terpetakan ke satu akun Muse pada relay. Bila relay merotasi akun, panel tidak bisa menjamin akun yang menjawab. Jaga ID tetap sama untuk mempertahankan label riwayat. Satu akun memproses satu tugas pada satu waktu. Akun berbeda bisa berjalan paralel.

Mode demo menampilkan profil simulasi Riset, Naskah, dan Visual jika kamu belum mengatur profil. Untuk memakai layanan sungguhan, atur relay yang dapat dijangkau Railway dan set `DEMO=false`. Menu chat bot tetap memakai perintah layanan yang sudah ada. Pemilihan akun dilakukan dari Mini App.
