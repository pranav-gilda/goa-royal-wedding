// The film's credit roll: every card is one cue in this list. roll.html reads it and draws the frames.
// (The full demo of every card type, with placeholder text, is in archive/credits.demo.js.)
//
// Each cue: { at: start in seconds, dur: seconds on screen (fades included), type, ...fields }
// Optional on any cue: fadeIn (default 0.6), fadeOut (0.5), y (vertical centre as a fraction of the
// screen, default 0.47), drift (slow zoom over the card, default 0.018; 0 turns it off).
//
//   logo      label, logos: [{ src?, text?, caption?, h? }]  1-3 side by side
//   names     label, lines: ['Name, Role', ...]   font: 'sans' (default) | 'serif', size
//   list      label, groups: [[...], [...]]
//   grateful  label, lines: ['Name', '(ORG)', 'role']
//   tribute   text? (handwritten, written on; leave out for a photo-only card), photos: [...] for a dissolving set,
//             photo: { src?, text?, caption?, w?, h? }, photoSide: 'right' | 'left'
//   note      lines: ['line', { text, indent }]
//   presents  name, sub ('PRESENT')
//
// Handwritten cues also take: font ('La Belle Aurore' default, or 'Homemade Apple'), size, writeDelay.

// tribute: one card. 'We miss you…' writes on once and stays; the photos dissolve one into the next.
// Each photo is fully on screen for photoHold seconds; dissolve is the cross-fade between photos.
// dur = fadeIn + photos × photoHold + (photos − 1) × dissolve + fadeOut
const TRIBUTE_PHOTO = { w: 440, h: 560 };

window.CREDITS = {
  cues: [
    { at: 0.5, dur: 12.7, type: 'tribute', text: 'We miss you…', writeDelay: 0.5, photoHold: 3.4, dissolve: 0.7,
      photos: [
        { ...TRIBUTE_PHOTO, src: 'assets/tribute/ghanshyam-dasji-gilda.jpg', caption: 'स्व. श्री Ghanshyam Dasji Gilda' },
        { ...TRIBUTE_PHOTO, src: 'assets/tribute/rajesh-gilda.jpg', caption: 'स्व. श्री Rajesh Gilda' },
        { ...TRIBUTE_PHOTO, src: 'assets/tribute/om-prakashji-mundada.jpg', caption: 'स्व. श्री Om Prakashji Mundada' },
      ] },

    // long fade-out so the music's 1.8 s end fade lands with the picture
    { at: 13.6, dur: 4.6, fadeOut: 1.6, type: 'presents', name: 'The Families of Hrishikesh & Nandita', sub: 'Present' },
  ],
  end: 18.4,
};
