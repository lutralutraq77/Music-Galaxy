/* The artists in the cloud. home = place on the similarity map (-1..1 each way), sky = their style on the big map, and how far from its middle (my guesses); heavy = calm 0 to heavy 1; cover(name, kind of picture, darkest, middle, light, accent) is drawn by covers.js */
(function () {
  const cover = window.cover;
  window.CLOUD = {
    totalStreams: 14136,
    /* Every song length is a placeholder (3:30), not the real one */
    sampleLength: 210,
    /* Who is similar to whom, 0..1. Estimates for the mockup, not from any music service. */
    links: [
      ['Ad Infinitum', 'Melissa Bonny', 1],
      ['Ad Infinitum', 'Future Palace', 0.8],
      ['Melissa Bonny', 'Future Palace', 0.55],
      ['Future Palace', 'Spiritbox', 0.6],
      ['Ad Infinitum', 'Maphra', 0.35],
      ['Spiritbox', 'Maphra', 0.6],
      ['Bring Me The Horizon', 'Maphra', 0.65],
      ['Spiritbox', 'Bad Omens', 0.75],
      ['Spiritbox', 'Poppy', 0.65],
      ['Poppy', 'Bad Omens', 0.55],
      ['Bad Omens', 'Bring Me The Horizon', 0.8],
      ['Bad Omens', 'Cannons', 0.3],
      ['Bring Me The Horizon', 'Cannons', 0.35],
      ['Cannons', 'Blurred', 0.45],
      ['Bring Me The Horizon', 'Blurred', 0.25],
      ['Blurred', 'Gracie Abrams', 0.45],
      ['Gracie Abrams', 'Mumford & Sons', 0.95]
    ],
    artists: [
      { name: 'Ad Infinitum', home: [-0.55, 0.02], sky: ['Symphonic metal', 0.008, -0.008, 0.03], heavy: 0.8, songs: ['Regicide', 'Outer Space', 'Surrender', 'My Halo'], albums: ['Single', 'Abyss', 'Abyss', 'Abyss'], rank: 1, streams: 1042, months: 'January, May, June', pic: cover('adInfinitum', 'band', '#0a1013', '#22363c', '#8fb0b4', '#3a2a22') },
      { name: 'Future Palace', home: [-0.12, 0.6], sky: ['Post-hardcore', 0, 0.004, 0], heavy: 0.75, songs: ['Flames', 'Malphas'], albums: ['Run', 'Distortion'], rank: 2, streams: 788, pic: cover('futurePalace', 'trio', '#0b1518', '#1f4a50', '#a9d2cc', '#d9c79a') },
      { name: 'Bad Omens', home: [0.78, -0.08], sky: ['Metalcore', 0.012, -0.012, 0.02], heavy: 0.85, songs: ['Specter'], albums: ['Single'], rank: 3, streams: 523, months: 'August', pic: cover('badOmens', 'ghost', '#1d1f1c', '#55584f', '#b9b8aa', '#8b8a7c') },
      { name: 'Bring Me The Horizon', home: [0.42, -0.42], sky: ['Metalcore', 0.014, 0.016, 0.015], heavy: 0.9, songs: ['Can You Feel My Heart'], albums: ['Sempiternal'], rank: 4, streams: 496, months: 'September', pic: cover('bringMe', 'band', '#4a3a2a', '#b39a72', '#f3e3bd', '#c9a25c') },
      { name: 'Poppy', home: [0.92, 0.5], sky: ['Alternative metal', 0, 0, 0.01], heavy: 0.8, songs: ['new way out'], albums: ['Negative Spaces'], rank: 5, streams: 375, months: 'November', pic: cover('poppy', 'solo', '#0a0a0a', '#8f8f8f', '#ffffff', '#101010') },
      { name: 'Mumford & Sons', home: [-0.94, -0.6], sky: ['Indie folk', 0, 0, 0], heavy: 0.15, songs: ['Badlands'], albums: ['Prizefighter'], rank: 6, streams: 366, months: 'March', pic: cover('mumford', 'trio', '#1c1c1c', '#5a5a5a', '#c6c6c6', '#2c2c2c') },
      { name: 'Spiritbox', home: [0.36, 0.42], sky: ['Metalcore', -0.016, 0.006, -0.01], heavy: 0.95, songs: ['Holy Roller'], albums: ['Eternal Blue'], rank: 7, streams: 355, months: 'October', pic: cover('spiritbox', 'band', '#10141c', '#38445a', '#93a3bd', '#1b2029') },
      { name: 'Cannons', home: [0.88, -0.72], sky: ['Dream pop', 0, 0, 0], heavy: 0.25, songs: ['Fire for You'], albums: ['Shadows'], rank: 8, streams: 316, months: 'April', pic: cover('cannons', 'trio', '#3a0d08', '#d1371f', '#ffb45c', '#f4e2c0') },
      { name: 'Melissa Bonny', home: [-0.88, 0.62], sky: ['Symphonic metal', -0.012, 0.012, 0.02], heavy: 0.7, songs: ['Snake Bite'], albums: ['Cherry Red Apocalypse'], rank: 9, streams: 298, pic: cover('melissa', 'solo', '#07191b', '#17585b', '#7cc9bd', '#10363a') },
      { name: 'Blurred', home: [0.12, -0.92], sky: ['Indie pop', 0.004, 0, 0.01], heavy: 0.4, songs: ['A song by Blurred'], albums: ['Album not known'], rank: 10, streams: 274, months: 'February', fan: 8, pic: cover('blurred', 'tree', '#2a0f08', '#d9571c', '#ffcf6b', '#ff8a1f') },
      { name: 'Maphra', home: [0.1, -0.08], sky: ['Metalcore', -0.008, -0.02, -0.02], heavy: 0.75, songs: ['Doomed', 'Circle With Me'], albums: ['Single', 'Single'], pic: cover('maphra', 'solo', '#0c0c0d', '#4c4a4a', '#a7a2a0', '#141313') },
      { name: 'Gracie Abrams', home: [-0.42, -0.72], sky: ['Singer-songwriter', 0, 0, 0], heavy: 0.1, songs: ['I Love You, I’m Sorry'], albums: ['The Secret of Us'], pic: cover('gracie', 'solo', '#3a3a3a', '#a9a9a9', '#f2f2f2', '#242424') }
    ],
    /* Real logos and photos, in place of the drawn portraits. All from Wikimedia Commons; the spec shows who made them */
    pictures: [
      { artist: 'Ad Infinitum', file: 'ad-infinitum.webp', by: 'Dario De Marco', licence: 'public domain', source: 'https://commons.wikimedia.org/wiki/File:Ad_Infinitum_-_Wacken_2026_-_Day_4-6.jpg' },
      { artist: 'Future Palace', file: 'future-palace.webp', by: 'Frank Schwichtenberg', licence: 'CC BY-SA 4.0', terms: 'https://creativecommons.org/licenses/by-sa/4.0/', source: 'https://commons.wikimedia.org/wiki/File:2024_Wacken_Open_Air_-_Future_Palace_07.jpg' },
      { artist: 'Bad Omens', file: 'bad-omens.webp', by: 'Bad Omens (logo)', licence: 'public domain', source: 'https://commons.wikimedia.org/wiki/File:Bad_Omens_logo.svg' },
      { artist: 'Bring Me The Horizon', file: 'bring-me-the-horizon.webp', by: 'Bring Me the Horizon (logo)', licence: 'public domain', source: 'https://commons.wikimedia.org/wiki/File:Bring_Me_the_Horizon_logo_2018.svg' },
      { artist: 'Poppy', file: 'poppy.webp', by: 'Justin Higuchi', licence: 'CC BY 2.0', terms: 'https://creativecommons.org/licenses/by/2.0/', source: 'https://commons.wikimedia.org/wiki/File:Poppy_@_The_Wiltern_08_24_2023_%2853407382618%29_%28cropped%29.jpg' },
      { artist: 'Mumford & Sons', file: 'mumford-and-sons.webp', by: 'Stefan Schäfer, Lich', licence: 'CC BY-SA 4.0', terms: 'https://creativecommons.org/licenses/by-sa/4.0/', source: 'https://commons.wikimedia.org/wiki/File:Mumford_&_Sons,_performing_at_Aviemore,_Scotland_2015.jpg' },
      { artist: 'Spiritbox', file: 'spiritbox.webp', by: 'Sven Mandel', licence: 'CC BY-SA 4.0', terms: 'https://creativecommons.org/licenses/by-sa/4.0/', source: 'https://commons.wikimedia.org/wiki/File:Spiritbox_-_2023155150908_2023-06-04_Rock_am_Ring_-_Sven_-_5DS_R_-_0029_-_5DSR3978_%28cropped%29.jpg' },
      { artist: 'Cannons', file: 'cannons.webp', by: 'Spaceagegirl174', licence: 'CC BY 4.0', terms: 'https://creativecommons.org/licenses/by/4.0/', source: 'https://commons.wikimedia.org/wiki/File:Cannons_Band.jpg' },
      { artist: 'Melissa Bonny', file: 'melissa-bonny.webp', by: 'Dario De Marco', licence: 'public domain', source: 'https://commons.wikimedia.org/wiki/File:Ad_Infinitum-85_%2854123328035%29_%28cropped%29.jpg' },
      { artist: 'Maphra', file: 'maphra.webp', by: 'Exeunter', licence: 'CC BY-SA 4.0', terms: 'https://creativecommons.org/licenses/by-sa/4.0/', source: 'https://commons.wikimedia.org/wiki/File:MAPHRA_%28cropped%29.jpg' },
      { artist: 'Gracie Abrams', file: 'gracie-abrams.webp', by: 'SWinxy', licence: 'CC BY 4.0', terms: 'https://creativecommons.org/licenses/by/4.0/', source: 'https://commons.wikimedia.org/wiki/File:Gracie_Abrams_at_the_2026_Met_Gala_268_%28cropped%29.jpg' }
    ]
  };
  window.CLOUD.pictures.forEach(p => { window.CLOUD.artists.find(a => a.name === p.artist).pic = 'pictures/' + p.file; });
})();
