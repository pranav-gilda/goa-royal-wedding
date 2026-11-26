// Opening-credits roll: every card is one cue in this list. roll.html reads it and draws the frames.
//
// Each cue: { at: start in seconds, dur: seconds on screen (fades included), type, ...fields }
// Optional on any cue: fadeIn (default 0.6), fadeOut (0.5), y (vertical centre as a fraction of the
// screen, default 0.47), drift (slow zoom over the card, default 0.018; 0 turns it off).
//
//   logo      label, logos: [{ src?, text?, caption?, h? }]  1-3 side by side. No src -> a "LOGO" placeholder
//             showing `text`. src is relative to this folder, e.g. 'logos/abc.png'.
//   names     label, lines: ['Name, Role', ...]   font: 'sans' (default) | 'serif', size (CSS px, default 38)
//   list      label, groups: [[...], [...]]        dense list, one or two groups, size default 27
//   grateful  label, lines: ['Name', '(ORG)', 'role']
//   tribute   text (handwritten, written on), photo: { src?, text?, caption? }, photoSide: 'right' | 'left'
//   note      lines: ['line', { text, indent }]   handwritten, written on line by line. indent in steps.
//   presents  name, sub ('PRESENT')
//
// Handwritten cues also take: font ('La Belle Aurore' default, or 'Homemade Apple'), size, writeDelay
// (seconds after `at` before the pen starts, default 0.45).
//
// Everything in [square brackets] is placeholder text to be replaced.
window.CREDITS = {
  cues: [
    { at: 0.4, dur: 3.0, type: 'logo', label: 'Sincere thanks',
      logos: [{ text: '[Family business]' }] },

    { at: 3.8, dur: 3.4, type: 'logo', label: 'Family businesses – India',
      logos: [
        { text: '[Business A]', caption: 'Shri [Name] ([Business A])' },
        { text: '[Business B]', caption: 'Smt. [Name] ([Business B])' },
      ] },

    { at: 7.6, dur: 3.0, type: 'logo', label: 'Wedding partners – Goa',
      logos: [{ text: '[Decor]' }, { text: '[Catering]' }, { text: '[Sound & light]' }] },

    { at: 11.0, dur: 3.8, type: 'names', label: 'Our sincere thanks to',
      lines: [
        'Shri [Name], [Relation]',
        'Smt. [Name], [Relation]',
        'Dr. [Name], [Role at the wedding]',
        '[Name] & family, [City]',
      ] },

    { at: 15.2, dur: 4.2, type: 'list', label: 'Acknowledgements',
      groups: [
        [
          '[Name], [Relation] – [City]',
          '[Name] & [Name], [Relation]',
          'The [Surname] family, [City]',
          '[Name], [Role]',
          '[Name], [Relation] – [City]',
          'The [Surname] family, [City]',
          '[Name] & [Name], [Relation]',
        ],
        [
          '[Venue team]',
          '[Decorator name]',
          '[Caterer name], [City]',
          '[Photographer name]',
          '[Mehendi artist name]',
        ],
      ] },

    { at: 19.8, dur: 3.2, type: 'grateful', label: 'We are grateful to',
      lines: ['Shri [Name]', '([ORGANISATION])', 'For [their help]'] },

    { at: 23.4, dur: 4.2, type: 'tribute', text: 'We miss you…', photo: { text: '[Name]' } },

    { at: 28.0, dur: 4.4, type: 'note',
      lines: ['Thank you…', { text: '[Name] and [Name]', indent: 1 }, { text: 'for being family…', indent: 2 }] },

    { at: 32.8, dur: 3.2, type: 'note', lines: ['We love you, [Name]…'] },

    { at: 36.4, dur: 3.8, type: 'presents', name: 'The Families of Hrishikesh & Nandita', sub: 'Present' },
  ],
};
