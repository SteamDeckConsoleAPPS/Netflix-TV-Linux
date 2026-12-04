# Netflix TV για Linux

Η αυθεντική τηλεοπτική εμπειρία του Netflix σε παράθυρο Linux, με στόχο τη θέαση από τον καναπέ και την πλοήγηση με χειριστήριο.

**Λειτουργικό development preview.** Επιβεβαιώθηκαν σύνδεση, προφίλ, ταινίες/επεισόδια και υπότιτλοι. Η αναπαραγωγή λειτουργεί και σε πραγματικό Steam Deck, ενώ ο development player έχει καταγράψει αποκωδικοποιημένο βίντεο **1920×1080**. **Το Netflix 4K δεν λειτουργεί.**

[English](README.md) · [Όλα τα apps](https://github.com/SteamDeckConsoleAPPS) · [Releases](https://github.com/SteamDeckConsoleAPPS/Netflix-TV-Linux/releases)

<!-- release-status:start -->
**AppImage:** [Λήψη 0.1.0-preview.2](https://github.com/SteamDeckConsoleAPPS/Netflix-TV-Linux/releases/tag/v0.1.0-preview.2) για Linux x86_64. Το preview του main καναλιού περιλαμβάνει τις διορθώσεις εκκίνησης για τη συμβατότητα των βιβλιοθηκών γραφικών του συστήματος και τα ιδιωτικά playback FIFOs, μαζί με τα διαγνωστικά `--check-graphics`.

Το συγκεκριμένο AppImage πέρασε τους απομονωμένους ελέγχους εργαλείων, συνθετικού renderer GLX/EGL και FIFO. Η προστατευμένη αναπαραγωγή και η δοκιμή αυτού του νέου αρχείου σε πραγματικό Steam Deck εκκρεμούν· δεν είναι επιβεβαιωμένη έκδοση 4K. Πηγές: [`d0ae6ef`](https://github.com/SteamDeckConsoleAPPS/Netflix-TV-Linux/tree/d0ae6ef824da72f8e407d138819b64e1c9315e67) στο [`fix/steamdeck-startup`](https://github.com/SteamDeckConsoleAPPS/Netflix-TV-Linux/tree/fix/steamdeck-startup). Το release παρέχει checksums, στοιχεία build/validation και τα δύο αναγκαία αρχεία πηγαίου κώδικα.
<!-- release-status:end -->

## Δυνατότητες

- Αυθεντικό TV UI, κατάλογος, artwork και εξατομικευμένο περιεχόμενο από την υπηρεσία.
- Πλοήγηση με χειριστήριο/πληκτρολόγιο, ποντίκι, ροδέλα και χειρισμός αφής.
- Native SDL/OpenGL ES rendering, καμπύλες γωνίες, πολύγλωσσο κείμενο και προαιρετικό planar I420 frame transport.
- Ιδιωτικά προφίλ εφαρμογής, cache και αριθμητικά διαγνωστικά στους XDG φακέλους.
- Λειτουργική διαδρομή H.264, χωριστά από την πειραματική εργασία HEVC/UHD.

## Εικόνες εφαρμογής

<table>
<tr><td width="50%"><img src="docs/screenshots/tv-home-modern.jpg" alt="Αυθεντική TV αρχική — καταγραφή με πάνω πλοήγηση." width="480" /><br />Αυθεντική TV αρχική — καταγραφή με πάνω πλοήγηση.</td><td width="50%"><img src="docs/screenshots/tv-home-compatibility.jpg" alt="Αυθεντική TV αρχική — καταγραφή πλοήγησης που επέλεξε η υπηρεσία." width="480" /><br />Αυθεντική TV αρχική — καταγραφή πλοήγησης που επέλεξε η υπηρεσία.</td></tr>
</table>

## Δοκιμή σε Steam Deck / Linux

Κατέβασε το AppImage από τα Releases όταν υπάρχει ελεγμένο asset, κάνε το εκτελέσιμο και άνοιξέ το πρώτα στο Desktop Mode. Πρόσθεσέ το στο Steam ως native Linux non-Steam game, **χωρίς Proton**. Ακολούθησε τις κανονικές οθόνες σύνδεσης της υπηρεσίας. Για το πρώτο setup χρειάζεται internet· ορισμένα playback runtimes ζητούν μία επανεκκίνηση.

Αν δεν υπάρχει FUSE, το `--appimage-extract-and-run` είναι η εναλλακτική των AppImages που το υποστηρίζουν. Κράτησε ενεργό το sandbox. Η φυσική δοκιμή κάθε app/έκδοσης/handheld παραμένει ξεχωριστή από την επιβεβαίωση λειτουργίας σε development PC.

## Χειρισμός

D-pad / αριστερός μοχλός → βελάκια · A → Enter · B → Esc · F11 → fullscreen. Υλοποιείται υβριδικός χειρισμός με ποντίκι, ροδέλα και αφή.

## Έλεγχοι και όρια

Οι εικόνες είναι πραγματικές προηγούμενες δοκιμές συμβατότητας, όχι υπόσχεση ότι κάθε σημερινό TV rollout είναι ίδιο. Οι αλλαγές UI εξαρτώνται από το build και το rollout του Netflix. Στο development PC παρατηρήθηκαν παγώματα, ενώ η δοκιμή σε πραγματικό Steam Deck είχε ομαλή αναπαραγωγή. Πολύωρη χρήση, πλήρης κατάλογος, suspend/resume και πλήρης κάλυψη χειρισμού χρειάζονται ακόμη δοκιμές. Το HEVC παραμένει πειραματικό· η αποκωδικοποίηση HEVC ή μία ένδειξη ποιότητας δεν αποδεικνύουν προστατευμένο UHD/HDR.

[Validation](docs/validation.md) · [Video quality](docs/video-quality.md) · [UHD investigation](docs/uhd-investigation.md) · [CENC research](docs/cenc-research.md)

<details>
<summary>Ανάπτυξη από τον πηγαίο κώδικα</summary>

Χρειάζονται Node.js 22/24, Python 3, C/C++ εργαλεία, SDL2/GLES, FFmpeg και Fontconfig. Η εκτέλεση από source απαιτεί χωριστά συμβατό TV asset set και CDM· δεν περιλαμβάνεται συνδεδεμένο runtime.

```sh
npm run native:check
npm run native:build
npm run check
npm test
python3 -m unittest discover -s test -p '*_test.py' -v
```

Με χωριστά παρεχόμενο συμβατό asset set:

```sh
npm start -- --assets-dir /absolute/path/to/assets \
  --build-id 20261127_54832 --ui-mode modern
```

Το `node src/app/main.cjs --help` δείχνει τις διαθέσιμες επιλογές. Κράτησε **H.264/software decoding** ως λειτουργική βάση. Αρχικοί πόροι, λογαριασμός και raw diagnostics μένουν εκτός Git.

</details>

## Credits

Ανεπίσημο project, χωρίς συνεργασία ή έγκριση της Netflix. Ο δικός μας κώδικας διατίθεται με την [άδεια MIT](LICENSE). Οι αναφορές προέλευσης, οι δημιουργοί των προσαρμοσμένων components και τα πλήρη απαιτούμενα notices βρίσκονται στο [Credits του αγγλικού README](README.md#credits) και ισχύουν και για αυτή την τεκμηρίωση.
