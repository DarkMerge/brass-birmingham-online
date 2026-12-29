// Log lines are saved with the game, so games started before the translation
// still hold English ones. Translate those when they are shown.

const LOG_NAMES = [
    ['Burton-on-Trent', 'Бертон-апон-Трент'],
    ['Stoke-on-Trent', 'Стоук-он-Трент'],
    ['Wolverhampton', 'Вулвергемптон'],
    ['Coalbrookdale', 'Колбрукдейл'],
    ['Kidderminster', 'Кіддермінстер'],
    ['Manufacturer', 'Мануфактура'],
    ['Brewery (N)', 'Броварня (пн.)'],
    ['Brewery (S)', 'Броварня (пд.)'],
    ['Cotton Mill', 'Текстильна фабрика'],
    ['Birmingham', 'Бірмінгем'],
    ['Shrewsbury', 'Шрусбері'],
    ['Gloucester', 'Ґлостер'],
    ['Warrington', 'Воррінгтон'],
    ['Nottingham', 'Ноттінгем'],
    ['Iron Works', 'Ливарня'],
    ['Uttoxeter', 'Уттоксетер'],
    ['Worcester', 'Вустер'],
    ['Coal Mine', 'Вугільна шахта'],
    ['Stafford', 'Стаффорд'],
    ['Tamworth', 'Тамворт'],
    ['Coventry', 'Ковентрі'],
    ['Nuneaton', 'Нанітон'],
    ['Redditch', 'Реддіч'],
    ['Cannock', 'Кеннок'],
    ['Walsall', 'Волсолл'],
    ['Pottery', 'Гончарня'],
    ['Brewery', 'Броварня'],
    ['Belper', 'Белпер'],
    ['Dudley', 'Дадлі'],
    ['Oxford', 'Оксфорд'],
    ['Derby', 'Дербі'],
    ['Stone', 'Стоун'],
    ['Leek', 'Лік'],
];

// The old messages were sometimes lower-cased, hence the /i flags.
const LOG_PHRASES = [
    [/^built (\d )?(canal|rail) links?: /i, (m, two, kind) => two ? 'прокладає 2 залізниці: ' : `прокладає ${kind.toLowerCase() === 'canal' ? 'канал' : 'залізницю'}: `],
    [/ and (?=.+\(1 beer consumed\))/i, ' та '],
    [/\(1 beer consumed\)/i, '(витрачено 1 пиво)'],
    [/^built (.+?)(?: level (\d+))? in /i, (m, what, level) => `будує: ${what}${level ? `, рів. ${level}` : ''} — `],
    [/ — sold (\d+) to market for £(\d+)/i, '; продано на ринок: $1 за £$2'],
    [/\(tile flipped!\)/i, '(жетон перевернуто)'],
    [/^developed (.+?)(?: and (.+))?$/i, (m, a, b) => `модернізує: ${a}${b ? ` і ${b}` : ''}`],
    [/^sold (.+) lv(\d+) for £(\d+) to cover income shortfall/i, 'продає підприємство «$1» (рів. $2) за £$3, щоб покрити нестачу'],
    [/\bsold (.+?) lv(\d+)/gi, 'продає: $1, рів. $2'],
    [/income spaces/gi, 'поділок прибутку'],
    [/free develop earned/gi, 'безкоштовна модернізація'],
    [/free develop:/gi, 'безкоштовна модернізація:'],
    [/\bvp\b/gi, 'ПО'],
    [/^took £(\d+) loan.*/i, 'бере позику £$1'],
    [/^scouted.*/i, 'проводить розвідку (отримує джокерів)'],
    [/^passed$/i, 'пасує'],
    [/^used merchant bonus: developed /i, 'бонус комерсанта: модернізує '],
    [/^could not pay income shortfall — lost (\d+) vp/i, 'не покриває нестачу і втрачає $1 ПО'],
    [/^game started with (\d+) players/i, 'Гра почалася, гравців: $1'],
    [/^canal era scoring/i, 'Підрахунок епохи каналів'],
    [/^canal era/i, 'Епоха каналів'],
    [/^rail era/i, 'Епоха залізниць'],
    [/^final scoring/i, 'Фінальний підрахунок'],
    [/^(.+)'s turn$/i, 'Хід: $1'],
];

const ENGLISH_LOG = /^(built|developed|sold|took|scouted|passed|used merchant|could not|game started|canal era|rail era|final scoring)|'s turn$/i;

function translateLogMessage(message) {
    if (!ENGLISH_LOG.test(message)) return message;
    let text = LOG_PHRASES.reduce((t, [pattern, to]) => t.replace(pattern, to), message);
    for (const [from, to] of LOG_NAMES) {
        const escaped = from.replace(/[()]/g, '\\$&');
        text = text.replace(new RegExp(escaped, 'gi'), to);
    }
    return text.replace(/ - /g, ' — ');
}
