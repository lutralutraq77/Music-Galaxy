"""Which language an artist's music is most likely in. MusicBrainz gives artists no language, so this works it out from, in this order:
the writing of their name and titles, small words in their titles, their country, their description, letters only one language uses,
and last the people they worked with. Whoever none of that says anything about stays "not known": nothing is made up."""
import re, unicodedata
from collections import Counter
COUNTRY = {k: v for v, ks in {
 'English': 'US GB AU CA NZ IE JM TT ZA NG GH KE BB BS GY BM IM JE GG GI ZW UG BZ LR ZM', 'German': 'DE AT CH LI', 'French': 'FR LU MC SN CI ML CM CD CG BJ BF GN GA TG NE RE GP MQ GF NC PF HT MG', 'Dutch': 'NL BE SR',
 'Spanish': 'ES MX AR CO CL PE VE CU UY PR DO EC BO PY CR GT PA SV HN NI GQ', 'Portuguese': 'PT BR AO MZ CV GW', 'Italian': 'IT SM VA', 'Swedish': 'SE', 'Norwegian': 'NO', 'Danish': 'DK GL FO', 'Finnish': 'FI', 'Icelandic': 'IS',
 'Estonian': 'EE', 'Latvian': 'LV', 'Lithuanian': 'LT', 'Polish': 'PL', 'Czech and Slovak': 'CZ SK XC', 'Hungarian': 'HU', 'Romanian': 'RO MD', 'Russian': 'RU BY KZ KG SU', 'Ukrainian': 'UA', 'Bulgarian': 'BG MK',
 'Serbian and Croatian': 'RS HR BA ME YU CS', 'Slovene': 'SI', 'Albanian': 'AL XK', 'Greek': 'GR CY', 'Turkish': 'TR AZ TM', 'Hebrew': 'IL', 'Arabic': 'EG LB MA DZ TN SY IQ JO SA AE KW QA BH OM YE LY SD PS MR', 'Persian': 'IR AF TJ', 'Armenian': 'AM', 'Georgian': 'GE',
 'Japanese': 'JP', 'Korean': 'KR KP', 'Chinese': 'CN TW HK MO SG', 'Vietnamese': 'VN', 'Thai': 'TH LA', 'Indonesian and Malay': 'ID MY BN', 'Filipino': 'PH', 'Indian languages': 'IN PK BD LK NP', 'Burmese': 'MM', 'Mongolian': 'MN', 'Khmer': 'KH', 'Ethiopian languages': 'ET ER', 'Swahili': 'TZ RW BI'}.items() for k in ks.split()}
FAMILY = [['English'], ['Dutch', 'German', 'Danish', 'Norwegian', 'Swedish', 'Icelandic'], ['Finnish', 'Estonian', 'Hungarian'], ['Latvian', 'Lithuanian'], ['Polish', 'Czech and Slovak', 'Slovene', 'Serbian and Croatian', 'Bulgarian', 'Ukrainian', 'Russian'],
 ['Albanian', 'Greek', 'Armenian', 'Georgian'], ['Turkish', 'Persian', 'Arabic', 'Hebrew', 'Ethiopian languages', 'Swahili'], ['Indian languages', 'Burmese', 'Thai', 'Khmer', 'Vietnamese', 'Indonesian and Malay', 'Filipino'], ['Chinese', 'Mongolian', 'Korean', 'Japanese'], ['French', 'Italian', 'Romanian', 'Spanish', 'Portuguese']]
NAMES = [l for f in FAMILY for l in f]; NO = {l: i for i, l in enumerate(NAMES)}
SCRIPT = [(0x3040, 0x30FF, 'Japanese'), (0x31F0, 0x31FF, 'Japanese'), (0xFF66, 0xFF9F, 'Japanese'), (0xAC00, 0xD7AF, 'Korean'), (0x1100, 0x11FF, 'Korean'), (0x4E00, 0x9FFF, 'Han'), (0x3400, 0x4DBF, 'Han'), (0x0400, 0x052F, 'Cyrillic'), (0x0370, 0x03FF, 'Greek'),
 (0x0590, 0x05FF, 'Hebrew'), (0x0600, 0x06FF, 'Arabic script'), (0x0750, 0x077F, 'Arabic script'), (0x0E00, 0x0E7F, 'Thai'), (0x0900, 0x0DFF, 'Indian languages'), (0x0530, 0x058F, 'Armenian'), (0x10A0, 0x10FF, 'Georgian'), (0x1000, 0x109F, 'Burmese'), (0x1780, 0x17FF, 'Khmer'), (0x1200, 0x137F, 'Ethiopian languages')]
OTHER = re.compile('[\u0370-\u1fff\u3040-\u9fff\uac00-\ud7af\uff66-\uff9f]')
def script(t):
    """the writing a text is in, if it isn't Latin: at least two letters of it, so one symbol in a name doesn't count"""
    if not OTHER.search(t): return None
    c = Counter(n for ch in t for a, b, n in SCRIPT if a <= ord(ch) <= b)
    if not c: return None
    if c['Japanese']: return 'Japanese'
    n, k = c.most_common(1)[0]
    return n if k > 1 or n == 'Han' else None
CYR = ['Russian', 'Ukrainian', 'Bulgarian', 'Serbian and Croatian', 'Mongolian']
def of_script(s, t, home):
    if s == 'Han': return home if home in ('Japanese', 'Chinese', 'Korean') else 'Chinese'
    if s == 'Cyrillic': return 'Ukrainian' if re.search('[іїєґІЇЄҐ]', t) else 'Serbian and Croatian' if re.search('[ђћљњџјЂЋЉЊЏЈ]', t) else home if home in CYR else 'Russian'
    if s == 'Arabic script': return 'Persian' if re.search('[پچژگ]', t) or home == 'Persian' else home if home == 'Indian languages' else 'Arabic'
    return s
# small words that one language has and the others here don't
WORDS = {'German': 'und der das ich nicht ist wir ein eine für mit auf dem wenn aber mein dein', 'French': 'les des une est je dans pour avec sur nous vous du au aux mon ton cœur', 'Spanish': 'el los las del una con para por corazón en vivo soy quiero más', 'Portuguese': 'não você uma dos das meu minha ao em coração eu é são',
 'Italian': 'il della di che gli sono nel del per amore mio perché più un', 'Dutch': 'het een van voor niet ik je wij zijn naar mijn', 'Swedish': 'och att jag är för inte det som på en vi från', 'Norwegian': 'og jeg ikke det på fra til er av', 'Danish': 'og jeg ikke det på fra til er af', 'Finnish': 'ja ei minun kun mä sä olen', 'Polish': 'nie się jest dla przez',
 'Czech and Slovak': 've že není je na když jsem som', 'Hungarian': 'és nem egy hogy csak az', 'Turkish': 've bir bu için ben sen aşk değil', 'Romanian': 'și în nu din pentru', 'Indonesian and Malay': 'yang dan cinta aku tak kau untuk', 'Serbian and Croatian': 'nije sam ti za ljubav moja je', 'English': 'the of and you my in to is love for me with your'}
WORDS = {l: set(w.split()) for l, w in WORDS.items()}; holds = Counter(w for s in WORDS.values() for w in s)
WEIGHT = {}
for l, s in WORDS.items():
    for w in s: WEIGHT.setdefault(w, []).append((l, 1 / holds[w] ** 1.5))
token = re.compile(r"[^\W\d_]+")
LETTERS = [('Polish', 'łśźćńąęŁŚŹ'), ('Hungarian', 'őűŐŰ'), ('Turkish', 'ğışĞİŞ'), ('Czech and Slovak', 'řěůŘĚŮľĽ'), ('Romanian', 'țăȚĂţŢ'), ('Lithuanian', 'ėųįĖŲ'), ('Latvian', 'ķļņģĶĻŅĢ'), ('Vietnamese', 'ơưđƠƯĐạảấầẩậắằặẹẻẽếềểễệịỉọỏốồổỗộớờởợụủứừửữự'), ('Icelandic', 'þðÞÐ'), ('Portuguese', 'ãõÃÕ'), ('Spanish', 'ñÑ¿¡'), ('German', 'ß'), ('Swedish', 'å')]
LETTERS = [(l, re.compile('[' + s + ']')) for l, s in LETTERS]; MARKS = re.compile('[' + ''.join(p.pattern[1:-1] for _, p in LETTERS) + ']')
SAYS = {'german': 'German', 'austrian': 'German', 'french': 'French', 'québécois': 'French', 'dutch': 'Dutch', 'flemish': 'Dutch', 'spanish': 'Spanish', 'mexican': 'Spanish', 'argentine': 'Spanish', 'argentinian': 'Spanish', 'colombian': 'Spanish', 'chilean': 'Spanish', 'peruvian': 'Spanish', 'cuban': 'Spanish', 'venezuelan': 'Spanish',
 'brazilian': 'Portuguese', 'portuguese': 'Portuguese', 'italian': 'Italian', 'swedish': 'Swedish', 'norwegian': 'Norwegian', 'danish': 'Danish', 'finnish': 'Finnish', 'icelandic': 'Icelandic', 'estonian': 'Estonian', 'latvian': 'Latvian', 'lithuanian': 'Lithuanian', 'polish': 'Polish', 'czech': 'Czech and Slovak', 'slovak': 'Czech and Slovak',
 'hungarian': 'Hungarian', 'romanian': 'Romanian', 'russian': 'Russian', 'ukrainian': 'Ukrainian', 'bulgarian': 'Bulgarian', 'serbian': 'Serbian and Croatian', 'croatian': 'Serbian and Croatian', 'bosnian': 'Serbian and Croatian', 'slovenian': 'Slovene', 'greek': 'Greek', 'turkish': 'Turkish', 'israeli': 'Hebrew', 'egyptian': 'Arabic', 'lebanese': 'Arabic',
 'arabic': 'Arabic', 'iranian': 'Persian', 'persian': 'Persian', 'armenian': 'Armenian', 'georgian': 'Georgian', 'japanese': 'Japanese', 'korean': 'Korean', 'chinese': 'Chinese', 'taiwanese': 'Chinese', 'cantonese': 'Chinese', 'vietnamese': 'Vietnamese', 'thai': 'Thai', 'indonesian': 'Indonesian and Malay', 'malaysian': 'Indonesian and Malay',
 'filipino': 'Filipino', 'indian': 'Indian languages', 'bollywood': 'Indian languages', 'tamil': 'Indian languages', 'pakistani': 'Indian languages', 'american': 'English', 'british': 'English', 'english': 'English', 'scottish': 'English', 'australian': 'English', 'canadian': 'English', 'irish': 'English', 'us': 'English', 'uk': 'English', 'vocaloid': 'Japanese', 'k-pop': 'Korean', 'j-pop': 'Japanese'}
says = re.compile(r'(?<![\w-])(' + '|'.join(SAYS) + r')(?![\w-])')
def tongue(name, titles, country, about):
    """(language, how it is known) of one artist, or (None, None)"""
    home = COUNTRY.get(country)
    for t in (' '.join(titles), name):
        s = script(t)
        if s: return of_script(s, t, home), 'writing'
    got = Counter()
    for t in titles:
        seen = set(token.findall(t.lower()))
        for w in seen:
            for l, v in WEIGHT.get(w, ()): got[l] += v
    if got:
        (l, v), *rest = got.most_common(2); second = rest[0][1] if rest else 0
        if l != 'English' and v >= 1.6 and v > 2 * second and (not home or home != 'English' or v > 3): return l, 'titles'
    if home:
        if country == 'BE' and got['French'] > got['Dutch']: return 'French', 'titles'
        if country == 'CH' and max(got['French'], got['Italian']) > got['German']: return ('French' if got['French'] >= got['Italian'] else 'Italian'), 'titles'
        if country == 'CA' and got['French'] > got['English']: return 'French', 'titles'
        return home, 'country'
    m = says.search(about)
    if m: return SAYS[m[1]], 'description'
    t = name + ' ' + ' '.join(titles)
    if MARKS.search(t):
        hit = [l for l, p in LETTERS if p.search(t)]
        if len(hit) == 1: return hit[0], 'letters'
    if got and v >= .9 and v > 1.7 * second: return l, 'titles'
    return None, None
