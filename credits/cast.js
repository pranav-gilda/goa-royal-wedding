// Cast & crew cards for cast.html (the "Sangeet night" bokeh section). One entry per card, in order.
//
// Each card: { role, name }            role in script, name in caps. A name wider than ~1350 px breaks after a
//                                      ", " / "&" / "and" onto 2 (or 3) centred lines; give lines: [...] to set them yourself.
//            { role, name, after }  after = a script line under the names (e.g. 'Presents')
//            { role, logo: { src, w } } a logo instead of the name (w = CSS px wide)
//            { role, rotate: [a, b, ...], rotateEvery }  the role stays while the names change: still k shows from
//               k*rotateEvery s into the card; the old still fades out fully before the next fades in. Each still
//               is a string (auto line breaks) or an array of lines.
//            { role, name, photo: { src, side, focus, radius, scale, allowUpscale } }  a Featuring card: the photo
//               sits beside the text, side 'left' | 'right'; focus = [x, y] centre of the soft oval as a fraction
//               of the photo, radius = [rx, ry] of the oval as a fraction of the photo (the photo's own edges are
//               feathered too); scale = CSS px per photo px (0.5 = the photo's own pixels at 4K); allowUpscale =
//               how far past its own pixels at 4K the layout check accepts. The name goes on two lines
//               (first name / surname) unless `lines` is given.
// Optional on any card: hold (seconds from this card's start to the next card's start),
//   mandala: { x, y, size } a faint turning mandala behind the card, centred at x, y (CSS px on the 1920x1080
//   frame; it may run off-frame) and size px across; { at: 'photo', size } centres it behind the Featuring photo.
// Spellings ("Gildda", "Gowlikar", "Rajshree") are as the family wrote them.
window.CAST = {
  // the mandala behind some cards: how faint (0-1), and how fast it turns (degrees per second)
  mandala: { src: 'assets/cast/mandala-gold.png', opacity: 0.12, degPerSec: 5 },
  lead: 0.5,          // seconds of bokeh (fading up from black) before the first card
  featureHold: 3.4,   // default hold for photo cards
  hold: 2.91,         // default hold for every other card
  tail: 1.5,          // seconds after the last card's slot until the end (the last card leaves, then the bokeh fades to black)
  cards: [
    { role: 'The families of', lines: ['Hrishikesh & Nandita'], after: 'Presents', hold: 3.6, mandala: { x: 960, y: 540, size: 1000 } },
    { role: 'Featuring…', name: 'Hrishikesh Gilda',
      photo: { src: 'cast-photos/groom-hrishikesh.jpg', side: 'left', focus: [0.5, 0.5], radius: [0.5, 0.5], scale: 0.886, allowUpscale: 1.8, frame: 'arch' },
      mandala: { at: 'photo', size: 1060 } },
    { role: 'Featuring…', name: 'Nandita Gowlikar',
      photo: { src: 'cast-photos/bride-nandita.jpg', side: 'right', focus: [0.5, 0.5], radius: [0.5, 0.5], scale: 0.875, allowUpscale: 1.8, frame: 'arch' },
      mandala: { at: 'photo', size: 1060 } },
    { role: 'Costume Design by', logo: { src: 'assets/cast/iluush.png', w: 620 } },
    { role: 'Production Design and Stylists', name: 'Mahesh Gildda & Hrishi Gilda', mandala: { x: 170, y: 560, size: 1000 } },
    { role: 'Food Stylist', name: 'Meenakshi Gilda' },
    { role: 'Casting by', name: 'Dinesh & Sangeeta Gilda' },
    { role: 'Music & Lyrics', name: 'Satish & Deepali Gilda', mandala: { x: 960, y: 540, size: 860 } },
    { role: 'Wedding Creatives', name: 'Kalpana Lakhotiya' },
    { role: 'Makeup Artists', name: 'Namita Bajaj & Pooja Gilda', mandala: { x: 1750, y: 520, size: 1000 } },
    { role: 'Action Director', name: 'Aditya Gilda' },
    { role: 'Background Score & DJ', name: 'Anirudh Gilda', mandala: { x: 960, y: 540, size: 900 } },
    { role: 'Health & Fitness', name: 'Siddharth Gilda' },
    { role: 'Production Coordinator', name: 'Trivikram Gilda', mandala: { x: 200, y: 520, size: 960 } },
    { role: 'Cinematography & Photography', name: 'Parth & Riddhi Lakhotiya' },
    { role: 'Editing & Screenplay', name: 'Pranav Gilda', mandala: { x: 960, y: 540, size: 900 } },
    { role: 'Choreographed by', name: 'Shashwat Gilda', mandala: { x: 1730, y: 560, size: 980 } },
    { role: 'Special Thanks', name: 'Vijayji Lakhotiya, Bharatji Bajaj' },
    { role: 'Produced by', name: 'Rajshree Gilda', mandala: { x: 960, y: 540, size: 900 } },
    { role: 'Story & Direction', name: 'Mahesh Gildda' },
    { role: 'Our gratitude to', hold: 6.5, rotateEvery: 3.0,
      rotate: [['Ajayji and Nirupaji', 'Gowlikar & Family'], ['Susheela Devi, Pavan Kumarji,', 'Sarita Mundada & Family']],
      mandala: { x: 190, y: 540, size: 1000 } },
    { role: 'With the blessings of', lines: ['Yashoda Devi', 'Gilda'], hold: 3.6,
      photo: { src: 'cast-photos/dadi-yashoda.jpg', side: 'left', focus: [0.5, 0.5], radius: [0.5, 0.5], scale: 0.7, allowUpscale: 1.45, frame: 'arch' },
      mandala: { at: 'photo', size: 1060 } },
  ],
};
