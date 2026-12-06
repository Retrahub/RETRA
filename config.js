/*
 * RETRA — site settings
 * Isi nilai di bawah ini, simpan, lalu refresh halaman.
 * Kosongkan ("") kalau belum ada: tombolnya tetap tampil dan mengarah ke bagian halaman ini.
 * Link komunitas (x, telegram) yang kosong disembunyikan dari footer.
 */
window.RETRA_CONFIG = {
  // Contract address token $RETRA di Robinhood Chain, contoh: "0x1234...abcd"
  contractAddress: "",

  links: {
    app: "app/",        // aplikasi (Swap, Callouts)
    swap: "app/#swap",  // tombol "Swap now" / "Open Swap"
    feed: "app/#feed",  // tombol "Open Callouts"
    guide: "guide/",    // panduan untuk pemula
    docs: "https://github.com/Retrahub/RETRA#readme", // dokumentasi teknis (developer)
    github: "https://github.com/Retrahub/RETRA",      // repo publik
    x: "",              // akun X / Twitter, contoh: "https://x.com/retra"
    telegram: "",       // grup / channel Telegram, contoh: "https://t.me/retra"
    explorer: "",       // halaman kontrak di block explorer
  },

  // Server RETRA (dipakai untuk menampilkan callout terbaru di landing page)
  api: "https://retra-api.retra-api.workers.dev",

  // Cloudflare Web Analytics (gratis, tanpa cookie): isi dengan token dari dashboard Cloudflare.
  // Kosong = tidak ada statistik pengunjung.
  analyticsToken: "",
};
