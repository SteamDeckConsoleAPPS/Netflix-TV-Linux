# Application trust anchors

`netflix-partner-root.pem` is the public **Netflix Partner Root** X.509 CA certificate from the TV runtime's trust store. It contains a public key, not a private key, account credential or device certificate. Its PEM SHA-256 is `0c4f0fdf003399a2ffd3225810b241b3f8b52d46145bf224c0ca323bf847079c`.

`netflix-primary-root-2009.pem` is the public **Primary Certificate Authority (2009)** from the same retained TV trust store. Its PEM SHA-256 is `2032814fe46edd72283fefb4ded1c6ec44bd1c5907fb8b924d6f3bc5feaddb20`; its certificate DER SHA-256 fingerprint is `0A:4A:82:40:5E:24:04:23:71:0D:92:76:ED:1D:3E:03:B8:D6:EB:DF:31:87:C4:B0:3F:09:65:5F:BF:CC:BD:6E`.

On 2026-12-02, the `secure.netflix.com` TLS chain used a Netflix intermediate and a cross-signed `Primary CA RSA 4096 G4 2023` certificate issued by this root. Verification with the TV application's existing trust store succeeded. Public browser CA stores alone do not necessarily include this TV service anchor.

The same day's `api-global.netflix.com` chain instead included the RSA G4 root cross-signed by **Primary Certificate Authority (2009)**. `nrdp.logs.netflix.com` used an ECC intermediate and an ECC G4 root cross-signed by that 2009 authority. A fresh setup containing only Partner Root failed both routes with `UNABLE_TO_GET_ISSUER_CERT_LOCALLY`; the additional exact public 2009 root addresses those observed chains. The self-signed RSA/ECC G4 variants and unrelated local roots are not imported.

First-run setup combines these explicitly pinned public certificates with the packaged public CA bundle. The resulting trust file is used only by the application. Setup does not change system trust, disable certificate validation, copy arbitrary user certificates or ship a captured account-specific policy.
