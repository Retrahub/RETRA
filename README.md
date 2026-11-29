# RETRA

**Best price. Fair hours. Proven calls.**

🌐 **Website:** https://retrahub.netlify.app (Netlify) · https://retrahub.github.io/RETRA/ (GitHub Pages)

Kedua website di-host gratis dan otomatis ter-update setiap ada push ke `main`, dalam 1–2 menit.

RETRA adalah pasar token saham di Robinhood Chain (AAPL, NVDA, TSLA, dll.) dengan tiga alat. Semuanya tidak pernah memegang dana pengguna:

| Alat | Isi | Status |
|---|---|---|
| **Swap** | Membandingkan harga di semua pool dan memilih rute terbaik, dipecah ke beberapa pool kalau lebih untung | Segera hadir |
| **Pools** | Pool token saham yang fee dan batas flow-nya mengikuti sesi bursa New York, plus lelang pembukaan | Segera hadir (jam sesi sudah live) |
| **Callouts** | Posisi LP dijadikan postingan yang dicek di chain, dengan feed status live | **Live** |

Landing page punya jam pasar New York yang live (ring 24 jam dan hitung mundur ke sesi berikutnya), contoh kutipan rute yang interaktif (ilustrasi, bukan harga live), dan callout terbaru yang diambil dari server.

## Swap (beta)

🔵 **App:** https://retrahub.netlify.app/app/#swap

- Harga **live** untuk 13 token saham (AAPL, NVDA, TSLA, SPY, QQQ, MSFT, GOOGL, AMZN, META, PLTR, AMD, COIN, NFLX) ↔ USDG, diambil dari **Uniswap v4 Quoter resmi** (`0x8dc1…8f94`) untuk setiap pool. Pool terbaik ditandai, dan selisih pool lain ditampilkan.
- Bisa **Beli** (USDG → saham) atau **Jual** (saham → USDG). Harga diperbarui otomatis setiap 15 detik.
- **Swap langsung di RETRA (beta)**, lewat kontrak resmi Uniswap (`app/swap-tx.js`):
  1. `token.approve(Permit2, jumlah pas)`, hanya kalau izinnya belum cukup.
  2. `Permit2.approve(token, Universal Router, jumlah pas, 30 menit)`, hanya kalau belum ada.
  3. Swap dengan `UniversalRouter.execute` (`V4_SWAP`: `SWAP_EXACT_IN_SINGLE` → `SETTLE_ALL` → `TAKE_ALL`) di pool terbaik, dengan batas minimum yang diterima sesuai slippage (0.1% / 0.5% / 1%).

  Sebelum minta tanda tangan, setiap swap **disimulasikan di chain** dari alamat pengguna, dan tidak dikirim kalau simulasinya gagal. Universal Router di Robinhood Chain (`0x204F…0498`, versi 2.1.2) punya field tambahan `minHopPriceX36` di `ExactInputSingleParams` (dicek dari source yang terverifikasi). RETRA mengisinya 0, sedangkan `amountOutMinimum` tetap berlaku. Encoding sudah diuji dengan `eth_simulateV1` pada saldo asli di chain, untuk beli dan jual: token keluar dari pemanggil dan hasilnya masuk kembali ke pemanggil, persis sesuai quote.
- Tombol **Swap on Uniswap** tetap ada sebagai alternatif: aplikasi Uniswap terbuka dengan token dan jumlah yang sudah terisi.
- **Filter keamanan:** hanya pool **tanpa hook khusus** dan dengan **fee maksimal 1%** yang ditampilkan. Banyak pool di Robinhood Chain memasang fee 50–99% (jebakan) atau menjalankan kode hook yang belum diperiksa.
- Daftar pool ada di `app/pools.json` dan dibuat oleh `node tools/discover-pools.mjs`, yang mencari event `Initialize` di PoolManager untuk setiap pasangan token/USDG, mengecek likuiditas, lalu mencoba quote. Jalankan ulang skrip ini sesekali untuk menangkap pool baru (butuh `npm install` di `api/` dulu; memakan waktu sekitar 10–15 menit).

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

## Struktur

```
index.html       halaman utama
styles.css       semua style (dark theme, responsif)
config.js        PENGATURAN: contract address, link tombol, bahasa awal
i18n.js          terjemahan Bahasa Indonesia (tombol EN / ID di navbar)
script.js        interaksi: jam sesi New York, grafik bins, kartu callout, terminal, verdict, ganti bahasa
serve.js         server statis kecil untuk preview lokal
assets/logo.svg  logo dan favicon
app/index.html   aplikasi MVP: login wallet + posisi LP
app/app.js       logika app (viem dari CDN, tanpa build step)
app/app.css      style khusus app
app/chain.js     Robinhood Chain + alamat kontrak Uniswap v4
contracts/       smart contract (Hardhat): RetraProof.sol, tes, skrip kunci dan deploy
```

Tidak ada build step dan tidak ada dependency.

## Mengisi contract address dan link

Buka `config.js`, isi nilainya, simpan, lalu refresh halaman:

```js
contractAddress: "0x...",            // muncul di chip CA dan section $RETRA, bisa di-copy
links: {
  app: "https://app.retra.xyz",      // tombol "Launch app"
  docs: "https://docs.retra.xyz",    // tombol "Docs"
  x: "https://x.com/retra",          // link X / Twitter di footer
  github: "",
  explorer: "",
},
```

Link yang dikosongkan tetap tampil dan mengarah ke bagian di halaman ini.

## Bahasa

Tombol **EN / ID** di navbar mengganti seluruh teks. Pilihan pengunjung diingat di browser mereka.
Teks baru di `index.html` perlu ditambahkan juga terjemahannya di `i18n.js` (bagian `text`).

## Menjalankan di komputer

```bash
node serve.js
```

Lalu buka http://localhost:5173

## Yang masih placeholder

Di `config.js`, contract address `$RETRA` (tampil "TBA") dan link Docs, X, GitHub, explorer masih kosong. Tombol **Launch app** sudah mengarah ke `app/`.
