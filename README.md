# ♠ icecream

👉 **Zagraj w przeglądarce:** [https://szym-lipinski.github.io/icecream/](https://szym-lipinski.github.io/icecream/)

Prosta, klasyczna przeglądarkowa gra karciana, w której mierzysz się z botem **lub ze znajomym / losowym graczem online (Multiplayer przez Firebase Realtime Database)**. Projekt jest **open source** (licencja MIT) i hostowany na **GitHub Pages** bez żadnego kroku budowania.

## 🎮 Zasady gry

1. W grze używana jest standardowa talia **52 kart** (4 kolory × 13 figur: A, 2–10, J, Q, K).
2. Obaj gracze otrzymują po **6 zakrytych stosów** po **4 karty** każdy (24 karty na gracza).
3. Pozostałe **4 karty** leżą **odkryte na środku stołu** — są wspólne dla obu graczy.
4. Celem gry jest skompletowanie wszystkich **6 stosów** tak, aby każdy stos zawierał **4 karty o tym samym numerze/figurze**.
5. W jednej chwili w ręce możesz trzymać **tylko jeden stos**.
6. Karty wymieniasz poprzez szybkie oddanie dowolnej liczby kart (1–4) z ręki na stół i wzięcie **dokładnie takiej samej liczby** kart ze stołu do ręki.
7. Gdy stos w ręce ma 4 identyczne karty, należy go **odwrócić**, aby pokazać wszystkim, jaką figurę udało się zebrać.
8. W momencie skompletowania wszystkich **6 stosów** ostatni gotowy stos odwraca się automatycznie i natychmiast wygrywasz!

## ⌨️ Sterowanie

- **Kliknięcie stosu** lub klawisze **`1`–`6`** — podnieś stos do ręki (ponowne kliknięcie lub **`Esc`** odkłada go na miejsce).
- **Wybór wielu kart** — kliknij 1–4 karty w ręce oraz tyle samo kart na stole, a następnie kliknij **„Wymień”** lub naciśnij **`Spacja`** / **`Enter`**.
- **Szybka wymiana 1↔1** — przeciągnij kartę z ręki (myszą lub palcem na tablecie/telefonie) bezpośrednio na wybraną kartę na stole **lub** kliknij dwukrotnie kartę na stole, gdy w ręce zaznaczona jest dokładnie jedna karta.
- **Odwrócenie gotowego stosu** — kliknij przycisk **„Odwróć stos!”**, kliknij jego slot albo naciśnij **`Spacja`** / **`F`**.
- **Przełącznik widoku** — przycisk **„Widok: Wachlarz / Stół”** pozwala przełączać układ Twoich kart między kartami trzymanymi w dłoni a płaskim układem na stole.
- **Ukryte ruchy bota (domyślnie)** — domyślnie ruchy bota są niewidoczne i u bota pojawiają się wyłącznie gotowe, odwrócone stosy (przycisk **„Ruchy bota: Ukryte / Widoczne”** pozwala włączyć pełny podgląd animacji bota).
- **Pauza / Zasady** — przycisk **Zasady** (zatrzymuje grę na czas czytania).

## 🤖 Poziomy bota

- **Łatwy (Spokojny)** — wolniejsze reakcje i wymiana po 1 karcie naraz.
- **Średni (Klasyczny)** — zapamiętuje przeglądane stosy i wymienia maks. 2 karty naraz.
- **Trudny (Szybki)** — szybsze reakcje, pełna pamięć sprawdzonych stosów i maks. 2 karty naraz (przy odświeżaniu stołu zawsze po 1 karcie). Przed ostatnią wymianą dającą botowi wygraną następuje krótkie opóźnienie, dające szansę na kontrę.
- **Specjalne okazje na stole (wszystkie poziomy)** — gdy na stole leżą **3 takie same karty**, a bot ma czwartą w stosie, bierze od razu wszystkie **3**; gdy na stole leżą **4 identyczne karty**, zawsze zabiera wszystkie **4** do dowolnego nieukończonego stosu, wyrzucając 4 z ręki.

## 🌐 Tryb Multiplayer (Firebase Realtime Database)

Gra obsługuje rozgrywkę online wzorowaną na architekturze **Pathball**:

- **Twój nick** — opcjonalne pole na nick (zapisywane lokalnie; bez nicku grasz jako `Gracz 1` / `Gracz 2`).
- **Szybki mecz** — wspólna kolejka matchmakingu (`matchmaking/queues/normal`) z transakcjami, heartbeatem co 15 s i automatycznym parowaniem dwóch graczy do pokoju.
- **Utwórz prywatny pokój** — tworzy pokój z 4-znakowym kodem wyświetlanym nad planszą (kliknięcie kopiuje kod do schowka).
- **Dołącz kodem** — dołączenie do prywatnego pokoju znajomego po wpisaniu 4-znakowego kodu.
- **Atomowe wymiany kart** — każda wymiana na wspólnym stole wykonuje się przez transakcję Firebase (`runTransaction`), dzięki czemu przy jednoczesnym kliknięciu tej samej karty talia 52 kart nigdy się nie rozjeżdża, a spóźniony gracz widzi komunikat *„<Nick> Cię uprzedził!”*.
- **Rewanż za zgodą obu graczy** — po partii gra pyta *„Rewanż?”*; nowa runda startuje dopiero, gdy obaj gracze się zgodzą.
- **Czat** — prosty czat między graczami w pokoju (`rooms/<KOD>/chat`): ikonka dymka w rogu ekranu (iPad / dotyk) lub klawisz **Enter** na komputerze. Działa także na ekranie rewanżu.

### Konfiguracja własnej bazy Firebase

1. Wejdź do [Firebase Console](https://console.firebase.google.com/) i utwórz nowy projekt.
2. W menu **Build → Realtime Database** kliknij **Create Database** (wybierz region np. `europe-west1`) i w zakładce **Rules** wklej zawartość pliku [`database.rules.json`](database.rules.json).
3. W **Project Settings → General → Your apps** dodaj aplikację **Web (`</>`)** i skopiuj obiekt `firebaseConfig` do pliku [`src/firebase-config.js`](src/firebase-config.js).

## 🚀 Uruchomienie lokalne

Projekt nie wymaga `npm install` ani procesu budowania — wystarczy dowolny lokalny serwer statyczny:

```bash
# Python 3
python3 -m http.server 8000
```

Następnie otwórz `http://localhost:8000` w przeglądarce.

## 🌐 Wdrożenie na GitHub Pages

1. Utwórz nowe repozytorium na GitHubie (np. `icecream`) i wypchnij do niego pliki tego projektu.
2. W repozytorium przejdź do **Settings → Pages**.
3. W sekcji **Build and deployment** wybierz:
   - **Source**: `GitHub Actions` (repozytorium zawiera gotowy plik `.github/workflows/pages.yml`), **lub**
   - **Source**: `Deploy from a branch`, gałąź `main`, folder `/ (root)`.
4. Po chwili gra będzie dostępna pod adresem `https://<twoja-nazwa>.github.io/icecream/`.

## 📁 Struktura projektu

```text
├── index.html                    # Główny dokument HTML
├── style.css                     # Style, animacje i motyw graficzny
├── database.rules.json           # Reguły bezpieczeństwa i indeksy Firebase Realtime Database
├── src/
│   ├── main.js                   # Inicjalizacja aplikacji, tryb bota i online
│   ├── online.js                 # Matchmaking, pokoje prywatne i transakcje Firebase
│   ├── firebase-config.js        # Konfiguracja połączenia z projektem Firebase
│   ├── game.js                   # Stan gry, talia i atomowe operacje na kartach
│   ├── bot.js                    # Sztuczna inteligencja bota (3 poziomy)
│   ├── ui.js                     # Renderowanie kart, lobby online, drag & drop, modale
│   └── audio.js                  # Syntezowane dźwięki Web Audio API
├── tests/
│   └── verify.mjs                # Testy integralności logiki gry (Node.js)
├── .github/workflows/pages.yml   # Automatyczne wdrożenie na GitHub Pages
└── LICENSE                       # Licencja MIT
```

## 🧪 Testy

Aby uruchomić testy logiki gry i symulację partii bot vs bot (wymaga Node.js 18+):

```bash
node tests/verify.mjs
```

## 📄 Licencja

Ten projekt jest udostępniany na licencji [MIT](LICENSE).
