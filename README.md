# RETRA

**Best price. Fair hours. Proven calls.**

🌐 **Website:** https://retrahub.netlify.app (Netlify) · https://retrahub.github.io/RETRA/ (GitHub Pages)

Kedua website di-host gratis dan otomatis ter-update setiap ada push ke `main`, dalam 1–2 menit.

RETRA adalah pasar token saham di Robinhood Chain (AAPL, NVDA, TSLA, dll.) dengan tiga alat. Semuanya tidak pernah memegang dana pengguna:

| Alat | Isi | Status |
|---|---|---|
| **Swap** | Membandingkan harga di semua pool dan memilih rute terbaik, dipecah ke dua pool kalau lebih untung; cek harga wajar vs Chainlink; bisa "bayar sekian" atau "dapat tepat sekian" | **Beta** |
| **Portfolio** | Saldo ETH, USDG dan semua token saham sebuah wallet, dalam dolar (hanya baca) | **Live** |
| **Pools** | 12 pool token saham yang fee dan batas swap-nya mengikuti sesi bursa New York | **Beta** (mainnet, belum diaudit) |
| **Callouts** | Posisi LP dijadikan postingan yang dicek di chain, dengan cek kejujuran dan tombol Tail | **Live** |

Website **hanya berbahasa Inggris** (pilihan owner, 7 Desember 2026). Halaman lain: panduan pemula `guide/`, kontrak & keamanan `security/`, dan syarat, risiko & privasi `terms/`.

Bisa **dipasang di HP** seperti aplikasi ("Add to Home screen"): `assets/manifest.webmanifest` + ikon `assets/icon-*.png` (sumbernya `tools/icon.html`). Mesin pencari membaca `sitemap.xml` dan `robots.txt`.

Landing page punya jam pasar New York yang live (ring 24 jam dan hitung mundur ke sesi berikutnya), contoh kutipan rute yang interaktif (ilustrasi, bukan harga live), dan callout terbaru yang diambil dari server.

## Swap (beta)

🔵 **App:** https://retrahub.netlify.app/app/#swap

- Harga **live** untuk 13 token saham (AAPL, NVDA, TSLA, SPY, QQQ, MSFT, GOOGL, AMZN, META, PLTR, AMD, COIN, NFLX) ↔ USDG atau ETH, diambil dari **Uniswap v4 Quoter resmi** (`0x8dc1…8f94`) untuk setiap pool. Pool terbaik ditandai, dan selisih pool lain ditampilkan.
- Bisa **Beli** atau **Jual**, dengan USDG atau ETH. Harga diperbarui otomatis setiap 15 detik.
- **Swap langsung di RETRA (beta)**, lewat kontrak resmi Uniswap (`app/swap-tx.js`):
  1. `token.approve(Permit2, jumlah pas)`, hanya kalau izinnya belum cukup.
  2. `Permit2.approve(token, Universal Router, jumlah pas, 30 menit)`, hanya kalau belum ada.
  3. Swap dengan `UniversalRouter.execute` (`V4_SWAP`: `SWAP_EXACT_IN_SINGLE` → `SETTLE_ALL` → `TAKE_ALL`) di pool terbaik, dengan batas minimum yang diterima sesuai slippage (0.1% / 0.5% / 1%).

  Sebelum minta tanda tangan, setiap swap **disimulasikan di chain** dari alamat pengguna, dan tidak dikirim kalau simulasinya gagal. Universal Router di Robinhood Chain (`0x204F…0498`, versi 2.1.2) punya field tambahan `minHopPriceX36` di `ExactInputSingleParams` (dicek dari source yang terverifikasi). RETRA mengisinya 0, sedangkan `amountOutMinimum` tetap berlaku. Encoding sudah diuji dengan `eth_simulateV1` pada saldo asli di chain, untuk beli dan jual: token keluar dari pemanggil dan hasilnya masuk kembali ke pemanggil, persis sesuai quote.
- **Split route:** RETRA juga mencoba membagi transaksi ke dua pool terbaik (10%–90%). Kalau hasilnya minimal 0,02% lebih banyak daripada pool tunggal terbaik, baris "Split route" muncul paling atas dan tombol swap memakainya: satu transaksi dengan `SWAP_EXACT_IN_SINGLE` dua kali, lalu satu `SETTLE_ALL` dan satu `TAKE_ALL` (batas minimum berlaku untuk total). Diuji dengan `eth_simulateV1` (beli SPY 5.000 USDG dibagi 70/30: hasil persis sama dengan quote; minimum terlalu tinggi → `V4TooLittleReceived`).
- **ETH:** tombol **USDG / ETH** di atas form memilih alat bayar (beli) atau hasil (jual). Dengan ETH, RETRA membandingkan pool token/ETH langsung dengan rute dua langkah **ETH → USDG → token** (dan sebaliknya saat jual), lalu memilih yang paling untung. Rute dua langkah tetap satu transaksi: `SWAP_EXACT_IN_SINGLE` dua kali, langkah kedua dengan `amountIn` 0 (memakai semua USDG hasil langkah pertama). Bayar dengan ETH tidak perlu approve: ETH ikut dikirim bersama transaksi, dan RETRA menyisakan 0,0001 ETH untuk gas. Diuji dengan `eth_simulateV1` (NVDA: beli langsung, beli lewat USDG, jual langsung, jual lewat USDG, dan minimum terlalu tinggi → `V4TooLittleReceived`).
- **Cek harga wajar (Chainlink):** di bawah daftar rute, RETRA membandingkan harga rute terbaik dengan harga Chainlink untuk token itu (dibaca langsung dari feed di chain, `app/prices.js`). Hijau kalau normal, kuning kalau lebih buruk dari 3%, merah kalau lebih buruk dari 10% (dan tombol swap minta konfirmasi dulu). Kalau bursa AS tutup, harga Chainlink tidak bergerak, jadi pesannya hanya informasi. NFLX belum punya feed Chainlink di Robinhood Chain. Dengan ETH, nilai ETH diambil dari pool USDG/ETH terbaik.
- **Jumlah pasti ("Get exactly"):** tombol **Pay / Get exactly** di atas kolom jumlah. "Get exactly" berarti pengguna menulis jumlah yang ingin **diterima** (misalnya tepat 1 AAPL), dan RETRA menghitung berapa yang harus dibayar (`quoteExactOutputSingle`). Transaksinya `SWAP_EXACT_OUT_SINGLE` (dua kali untuk rute lewat USDG, dari sisi hasil ke sisi bayar; langkah kedua dengan `amountOut` 0 = menutup semua utang USDG) → `SETTLE_ALL` (maksimum bayar) → `TAKE_ALL`. Router membatalkan swap kalau biayanya melewati maksimum atau pool tidak sanggup memberi jumlah pas. Bayar dengan ETH mengirim jumlah maksimum, lalu perintah `SWEEP` mengembalikan sisa ETH dalam transaksi yang sama. Approve token untuk jumlah maksimum itu.
- **Your recent swaps:** riwayat swap USDG/ETH ↔ token saham dari wallet yang tersambung, dibaca dari Blockscout. Hanya token asli dari daftar RETRA yang dihitung, karena ada token palsu yang menyamar sebagai "USDG". Sisi ETH dibaca dari nilai transaksi (ETH keluar) dan internal transaction (ETH masuk).
- **HP:** kalau browser tidak punya wallet, app menampilkan tombol "Open in OKX Wallet / MetaMask" (`assets/wallet-links.js`) yang membuka RETRA di browser bawaan aplikasi wallet.
- Tombol **Swap on Uniswap** tetap ada sebagai alternatif: aplikasi Uniswap terbuka dengan token dan jumlah yang sudah terisi.
- **Filter keamanan:** hanya pool **tanpa hook khusus** dan dengan **fee maksimal 1%** yang ditampilkan. Banyak pool di Robinhood Chain memasang fee 50–99% (jebakan) atau menjalankan kode hook yang belum diperiksa.
- **Tes swap otomatis:** `node tools/swap-sim.mjs AAPL NVDA` membangun swap dengan kode yang sama seperti app (`app/swap-tx.js`) dan menjalankannya dengan `eth_simulateV1` di data chain asli, memakai alamat buatan yang diberi 2 ETH hanya di dalam simulasi (tidak ada uang sungguhan, tidak ada kunci). Setiap tes berjalan di blok simulasi sendiri: ETH → USDG, USDG → saham (biasa dan split), ETH → saham (langsung dan lewat USDG), saham → ETH/USDG, semua versi "Get exactly", plus dua tes yang harus gagal (minimum terlalu tinggi, maksimum terlalu rendah). GitHub Actions menjalankannya **setiap Senin** dan setiap kali kode swap atau daftar pool berubah (`.github/workflows/swap-tests.yml`); kalau ada yang gagal, GitHub mengirim email ke pemilik repo.
- Daftar pool ada di `app/pools.json` dan dibuat oleh `node tools/discover-pools.mjs`, yang mencari event `Initialize` di PoolManager untuk setiap pasangan token/USDG, token/ETH, dan USDG/ETH, mengecek likuiditas, lalu mencoba quote. Pool ETH jumlahnya banyak dan sebagian besar hampir kosong, jadi hanya yang quote-nya mendekati pool terbaik yang disimpan (token/ETH: maks. 5 pool, minimal 50% dari yang terbaik; USDG/ETH: maks. 4 pool, minimal 95%). GitHub Actions menjalankannya otomatis **setiap Senin** (`.github/workflows/refresh-pools.yml`) dan hanya commit kalau ada pool yang bertambah atau hilang (`tools/pools-changed.mjs`), supaya kredit Netlify tidak terbuang. Bisa juga dijalankan manual dari tab Actions, atau di komputer (butuh `npm install` di `api/` dulu; sekitar 10–15 menit).

## Aplikasi MVP (Callouts Lite)

🧪 **App:** https://retrahub.github.io/RETRA/app/

Minggu 1 (hanya baca, tidak pernah mengirim transaksi):

- **Masuk dengan wallet**: connect (MetaMask, Rabby, dll.), lalu satu tanda tangan pesan (EIP-191, format mirip Sign-In with Ethereum). Tanpa gas.
- **Pindah jaringan**: tombol untuk pindah ke atau menambahkan Robinhood Chain di wallet.
- **Posisi LP**: membaca posisi Uniswap v4 milik wallet (atau alamat apa pun lewat `?address=0x...`) langsung dari Robinhood Chain: pair, range harga, harga sekarang, status in-range, fee, hook.

Sumber data (semua gratis):

| Data | Sumber |
|---|---|
| Daftar NFT posisi milik alamat | Blockscout API `robinhoodchain.blockscout.com` |
| Isi posisi (pool, tick, liquidity) | Uniswap v4 PositionManager `0x58da…4fa7` lewat Multicall3 |
| Harga pool sekarang | Uniswap v4 StateView `0xf333…673b` |
| RPC | `rpc.mainnet.chain.robinhood.com` (publik, ada rate limit) |

Alamat kontrak dan pengaturan chain ada di `app/chain.js`.

Minggu 2:

- **Login diverifikasi server**: app meminta nonce sekali pakai dari API, wallet menandatangani pesan, server memeriksa tanda tangan, lalu memberi token sesi 24 jam.
- **Posting callout**: di tab *Posisi saya*, posisi yang masih terbuka punya tombol **Posting callout** (maks. 280 karakter). Server mengecek di chain bahwa wallet itu pemilik posisinya dan posisinya masih berisi likuiditas. Link dan alamat 0x diblokir (anti-phishing), maksimal 10 callout per jam, satu callout per posisi.
- **Feed**: callout terbaru, dengan status dan harga yang dibaca langsung dari chain (saat posting → sekarang).

## API (Cloudflare Worker + D1)

🔌 **API live:** https://retra-api.retra-api.workers.dev (cek: `/health`)

Kode ada di `api/`. Database D1 `retra` ada di region APAC. Untuk RPC, server memakai endpoint publik gratis dari dRPC (`robinhood.drpc.org`), dengan RPC resmi Robinhood sebagai cadangan. Server tidak memakai RPC resmi sebagai yang utama karena RPC itu membalas 429 (*Too Many Requests*) untuk IP bersama milik Cloudflare. Endpoint: `POST /auth/nonce`, `POST /auth/verify`, `POST /auth/logout`, `GET /me`, `GET /callouts`, `POST /callouts`.

Menjalankan di komputer:

```bash
cd api
npm install
npm run db:local      # buat tabel di database lokal
npm run dev           # API di http://127.0.0.1:8787
```

Untuk tes lokal, file `api/.dev.vars` boleh berisi `DEV_ALLOW_ANY_OWNER="true"` supaya posting tidak mengecek pemilik posisi. Ini **hanya berlaku di localhost**, dan file itu tidak ikut ke Git maupun ke server.

Deploy ulang setelah mengubah kode API: `cd api && npm run deploy`.

Setup dari nol (sudah dilakukan sekali; butuh akun Cloudflare gratis):

```bash
cd api
npx wrangler login --device --scopes account:read user:read workers:write workers_scripts:write workers_tail:read d1:write
npx wrangler d1 create retra        # salin database_id ke wrangler.toml
npm run db:remote
npm run deploy                      # lalu isi API_URL di app/chain.js dengan URL workers.dev
```

## Kontrak dan kunci deployer

Smart contract RETRA ada di folder `contracts/` (Hardhat, dengan `package.json` sendiri supaya website tetap tanpa build step). Website dan API **tidak pernah** butuh private key: pengunjung menandatangani transaksi dengan wallet mereka sendiri. Kunci hanya dipakai untuk deploy, dari terminal kamu sendiri.

```bash
cd contracts
npm install
npm run key:new     # buat wallet deployer baru, ATAU:
npm run key:set     # simpan kunci wallet yang sudah ada (input tersembunyi)
npm run key:check   # alamat dan saldo di testnet dan mainnet (kunci tidak pernah ditampilkan)
```

- Kunci disimpan **hanya** di `contracts/.env`, yang di-ignore Git, jadi tidak ikut ter-push dan tidak ikut tampil di GitHub Pages.
- Skrip kunci menolak jalan kalau tidak dijalankan langsung di terminal (bukan lewat tool atau pipe).
- Pakai wallet khusus deployer, isi ETH secukupnya untuk gas, jangan wallet utama.
- Backup kunci sendiri (password manager). Kalau `contracts/.env` hilang tanpa backup, wallet-nya ikut hilang.
- Deploy ke testnet (chain 46630) dulu, baru mainnet (4663).

### RetraProof: escrow bounty USDG (modul Proof)

Kontrak `contracts/contracts/RetraProof.sol`. **Belum diaudit**, jadi ada batas maksimal per bounty (default 100 USDG di mainnet).

1. **Funder** membuat bounty: hash paper, hash manifest (commit kode, hash data, seed, toleransi), jumlah klaim (1–32), jumlah USDG, dan deadline (1–180 hari). USDG ditahan di kontrak.
2. **Node replikasi** (alamat yang didaftarkan owner) mengirim hasil run: hash bukti + satu verdict per klaim (1 Replicated, 2 Partial, 3 Failed, 4 Could not run).
3. Begitu **dua node berbeda** mengirim hasil dan verdict yang **sama persis**, verdict ditulis ke kontrak dan bounty dibayar 50/50 ke dua node itu. Bayarannya sama apa pun verdict-nya.
4. Funder bisa **cancel** selama belum ada run masuk. Kalau sampai deadline belum ada dua run yang cocok, **siapa pun** bisa memicu refund penuh ke funder.

Batas kuasa owner: menambah/menghapus node (node baru baru aktif setelah 2 hari), fee untuk bounty *baru* (maks. 5%, awalnya 0%), batas per bounty, dan pause (pause tidak pernah memblokir cancel atau refund). Owner tidak punya fungsi untuk memindahkan dana yang ditahan. Kepemilikan pindah dua langkah (`transferOwnership` lalu `acceptOwnership`), jadi nanti bisa diserahkan ke Safe.

```bash
cd contracts
npm test               # 20 tes kontrak
npm run deploy:testnet # testnet: ikut deploy tUSDG (token uji gratis, ada faucet())
npm run deploy:mainnet # mainnet: USDG asli, harus mengetik yes
```

Alamat hasil deploy tersimpan di `contracts/deployments/<network>.json`.

### RetraSessionHook: RETRA Pools (pool yang ikut jam bursa)

Kontrak `contracts/contracts/pools/RetraSessionHook.sol`: hook Uniswap v4 untuk 12 pool token saham/USDG (AAPL, NVDA, TSLA, SPY, QQQ, MSFT, GOOGL, AMZN, META, PLTR, AMD, COIN; NFLX tidak punya feed Chainlink di Robinhood Chain). **Belum diaudit**, dengan batas beta.

- Sebelum setiap swap, hook membaca sesi bursa New York (termasuk jam musim panas dan kalender libur NYSE) dan memasang fee LP: 0,05% reguler, 0,30% pra-pasar/setelah tutup, 0,50% malam, 1,00% tutup.
- Setelah swap: batas per swap dan per jam (per hari saat tutup) dalam USDG, dan selama harga Chainlink live, swap tidak boleh membuat harga pool lebih jauh dari pita harga (±2% reguler) kecuali mendekatkan.
- Harga Chainlink basi (> 26 jam) atau `oraclePaused()` di token → pool memakai aturan tutup.
- Hook tidak memegang dana dan tidak punya callback tambah/tarik modal, jadi modal LP selalu bisa ditarik, juga saat di-pause.
- Hanya owner yang bisa membuat pool (dimulai di harga Chainlink).

Halaman aplikasi: tab **Pools** (`app/pools.js`, logika LP di `app/lp-tx.js`). Daftar pool untuk website: `app/retra-pools.json`, ditulis oleh skrip deploy. Tab Swap ikut membandingkan harga dari pool RETRA.

```bash
cd contracts
npm test               # 74 tes (RetraProof + RETRA Pools, hook diuji dengan PoolManager Uniswap asli)
npm run fork:pools     # gladi bersih di salinan mainnet: PoolManager, feed, token, Quoter, PositionManager asli
npm run deploy:pools   # mainnet: hook + kalender + 12 pool, harus mengetik yes (aman dijalankan ulang)
```

Detail teknis, invarian, kekuasaan owner, dan batasan yang diketahui: `contracts/AUDIT.md`. Cara melapor masalah keamanan: `SECURITY.md`.

## Struktur

```
index.html       halaman utama (hanya bahasa Inggris)
styles.css       semua style (dark theme, responsif)
config.js        PENGATURAN: contract address, link tombol, link komunitas, token statistik
script.js        interaksi: jam sesi New York, contoh quote, callout terbaru, link dari config.js
serve.js         server statis kecil untuk preview lokal
guide/           panduan pemula (wallet, jaringan, ETH/USDG, cara swap dengan USDG atau ETH, tambah token)
terms/           syarat penggunaan, risiko, dan privasi
security/        semua alamat kontrak, kekuasaan owner (dibaca live dari chain), cara mengecek sendiri
robots.txt, sitemap.xml  untuk mesin pencari
assets/logo.svg  logo dan favicon
assets/og.png    gambar preview saat link dibagikan (sumbernya tools/og.html)
assets/doc.css   style halaman guide/, terms/ dan security/
assets/manifest.webmanifest, icon-*.png  supaya bisa dipasang di HP
assets/wallet-links.js  tombol "Open in OKX Wallet / MetaMask" untuk HP
tools/           discover-pools.mjs (daftar pool), pools-changed.mjs, swap-sim.mjs (tes swap), og.html, icon.html
.github/workflows/refresh-pools.yml  update daftar pool otomatis setiap Senin
.github/workflows/swap-tests.yml     tes swap otomatis setiap Senin dan setiap kode swap berubah
app/index.html   aplikasi MVP: login wallet + posisi LP
app/app.js       logika app (viem dari CDN, tanpa build step)
app/app.css      style khusus app
app/chain.js     Robinhood Chain + alamat kontrak Uniswap v4
app/swap.js      tab Swap: quote, rute, cek harga wajar, swap, riwayat
app/swap-tx.js   pembuat transaksi swap (exact input dan exact output)
app/prices.js    harga Chainlink + nilai ETH (dipakai Swap, Portfolio, security/)
app/portfolio.js tab Portfolio
contracts/       smart contract (Hardhat): RetraProof.sol, pools/RetraSessionHook.sol, tes, skrip kunci dan deploy, AUDIT.md
app/pools.js     tab Pools: sesi, aturan, harga, tambah/tarik modal, statistik LP
app/lp-tx.js     matematika likuiditas + calldata PositionManager (diuji di fork mainnet)
SECURITY.md      cara melapor masalah keamanan (tanpa bug bounty)
```

Tidak ada build step dan tidak ada dependency.

## Mengisi contract address dan link

Buka `config.js`, isi nilainya, simpan, lalu refresh halaman:

```js
contractAddress: "0x...",            // muncul di chip CA dan section $RETRA, bisa di-copy
links: {
  swap: "app/#swap",                 // tombol "Swap now" / "Open Swap"
  guide: "guide/",                   // tombol "Guide"
  x: "https://x.com/...",            // kolom Community di footer (kosong = disembunyikan)
  telegram: "https://t.me/...",      // kolom Community di footer (kosong = disembunyikan)
},
analyticsToken: "",                  // token Cloudflare Web Analytics (kosong = tanpa statistik)
```

Link X dan Telegram yang kosong disembunyikan dari footer; link lain yang kosong mengarah ke bagian di halaman ini.

### Statistik pengunjung (gratis, tanpa cookie)

**Aktif sejak 7 Desember 2026**, lewat penghitung milik RETRA sendiri. Lihat hasilnya di **https://retrahub.netlify.app/stats/** (atau JSON: `GET https://retra-api.retra-api.workers.dev/stats?days=30`).

- `assets/canonical.js` (dimuat di setiap halaman) mengirim satu `POST /hit` berisi path halaman, hanya di `retrahub.netlify.app`, dan dilewati kalau browser mengirim Do Not Track / Global Privacy Control.
- Server (`api/`) mencatat jumlah kunjungan per hari per halaman. Pengunjung dihitung sekali sehari lewat SHA-256 dari (garam acak harian, IP, browser); garamnya dihapus saat harinya berakhir dan hash-nya setelah dua hari. Tidak ada cookie dan tidak ada IP yang disimpan. Bot, localhost, dan situs lain diabaikan.
- Tabel D1: `page_views`, `daily_visitors`, `visitor_days`, `daily_salts` (lihat `api/schema.sql`).

Alternatif (tidak dipakai): Cloudflare Web Analytics, dengan mengisi `analyticsToken` di `config.js` dengan token dari dashboard Cloudflare → **Web Analytics → Add a site**. Token itu tidak bisa dibuat lewat login `wrangler`, jadi harus lewat dashboard.

## Bahasa

Website dan app **hanya berbahasa Inggris** sejak 7 Desember 2026 (pilihan owner). Tombol EN / ID dan `i18n.js` sudah dihapus.

## Menjalankan di komputer

```bash
node serve.js
```

Lalu buka http://localhost:5173

## Yang masih placeholder

Di `config.js`, contract address `$RETRA` (tampil "TBA"), link X, Telegram dan explorer, serta `analyticsToken` masih kosong.
