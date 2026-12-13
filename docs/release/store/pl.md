# BAIM: Born Again Imagus

## Krótki opis

Najedź na miniaturę lub link, aby obejrzeć zdjęcie, film lub album w Firefoksie. Powiększaj obrazy, przeglądaj albumy strzałkami i zapisuj wybrane pliki bez opuszczania strony.

## Opis

Najedź kursorem na miniaturę, aby zobaczyć większy obraz, przeczytać podpis lub odtworzyć film. Naciśnij Z, aby włączyć pełne powiększenie, a następnie przeciągnij obraz, żeby przyjrzeć się szczegółom. W albumie przechodź między elementami strzałkami w lewo i w prawo lub naciśnij A, aby zobaczyć całą galerię.

Wybierz położenie paska narzędzi i przyciski widoczne w podglądzie. Zmień skróty klawiszowe, ustaw opóźnienie podglądu lub ogranicz jego działanie do wybranych witryn. Możesz też zaimportować ustawienia z dodatków Imagus, Imagus mod i Imagus Reborn.

Naciśnij Ctrl+S, aby zapisać bieżący plik. Ustaw szablon nazwy pliku i osobne foldery dla różnych witryn. Włącz pobieranie masowe, aby wybierać elementy z galerii, filtrować pliki według rozmiaru lub typu oraz wstrzymywać i wznawiać pobieranie.

BAIM działa w Firefoksie na komputery od wersji 140. Zapisuje ustawienia lokalnie i nie zbiera danych telemetrycznych. Podgląd i pobieranie wymagają połączenia z witrynami udostępniającymi pliki. W opcjach możesz przeglądać i testować dołączone reguły obsługi witryn. Importuj reguły tylko z zaufanych źródeł, ponieważ mogą zawierać kod JavaScript.

## Uprawnienia

- Dostęp do danych na wszystkich stronach pozwala wykrywać miniatury i linki, także w osadzonych ramkach, oraz wczytywać pliki z innych domen.
- Pamięć lokalna (storage) służy do zapisywania ustawień i reguł.
- Pobieranie plików (downloads) pozwala zapisywać pliki pojedynczo i grupowo.
- Menu kontekstowe (menus) pozwala pominąć element lub rozpocząć pobieranie masowe po włączeniu tej funkcji.
- Zapis do schowka (clipboardWrite) pozwala na Twoje żądanie skopiować link, podpis lub obraz.
- Dostęp do ciasteczek (cookies) pozwala zachować właściwy kontener Firefoksa lub kontekst okna prywatnego przy wczytywaniu i pobieraniu plików.

### Uprawnienia opcjonalne

Obie funkcje są domyślnie wyłączone. BAIM prosi o dostęp dopiero przy ich włączaniu.

- Dostęp do historii przeglądania (history) pozwala oznaczać linki z podglądu jako odwiedzone lub usuwać je z historii skrótem klawiszowym.
- Niektóre witryny wymagają określonych nagłówków żądania, aby udostępnić plik. Gdy zaznaczysz „Zezwól regułom na zmianę nagłówków żądań”, Firefox poprosi o dwa uprawnienia. Uprawnienie webRequest pozwala rozpoznać pasujące żądania, a webRequestBlocking umożliwia zmianę nagłówków takich jak Referer lub Origin przed wysłaniem żądania. BAIM zmienia nagłówki tylko we własnych żądaniach oznaczonych przez reguły i kierowanych do obsługiwanych witryn. Wyłączenie tej opcji cofa oba uprawnienia.
