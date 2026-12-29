// Screen arrangement while the variants are being compared:
// ?layout=right (default), ?layout=sides or ?layout=classic. Remembered.
(() => {
    const KNOWN = ['right', 'sides', 'classic'];
    const asked = new URLSearchParams(location.search).get('layout');
    let layout = 'right';
    try {
        if (KNOWN.includes(asked)) localStorage.setItem('brassLayout', asked);
        layout = localStorage.getItem('brassLayout') || layout;
    } catch {
        if (KNOWN.includes(asked)) layout = asked;
    }
    document.body.dataset.layout = layout;
})();
