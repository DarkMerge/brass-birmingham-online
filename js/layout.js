// Screen arrangement while the variants are being compared:
// ?layout=sides (default), ?layout=right or ?layout=classic. Remembered.
(() => {
    const KNOWN = ['sides', 'right', 'classic'];
    const asked = new URLSearchParams(location.search).get('layout');
    let layout = 'sides';
    try {
        if (KNOWN.includes(asked)) localStorage.setItem('brassLayout', asked);
        layout = localStorage.getItem('brassLayout') || layout;
    } catch {
        if (KNOWN.includes(asked)) layout = asked;
    }
    document.body.dataset.layout = layout;
})();
