/** On paper a sheet of QR codes stands alone, from the top on: the frame's parts leave it. */
export const NOT_ON_THE_SHEET = { '@media print': { 'body:has(.qr-sheet) &': { display: 'none' } } } as const;
