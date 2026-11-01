// Generates a multi-page sample PDF (cell biology) for testing.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import fs from 'node:fs';

const pages: [string, string[]][] = [
  [
    'Cell Biology: Study Notes',
    ['Chapter 4 overview', 'This chapter introduces the structure and function of cells, the basic units of life. It covers organelles, membranes, transport and cellular energy.'],
  ],
  [
    '4.1 The Cell Theory',
    [
      'The cell theory states that all living things are made of one or more cells, that the cell is the basic unit of life, and that new cells arise from existing cells.',
      'A prokaryote is a single-celled organism that lacks a nucleus and membrane-bound organelles. Bacteria and archaea are prokaryotes.',
      'A eukaryote is an organism whose cells contain a nucleus and membrane-bound organelles. Plants, animals, fungi and protists are eukaryotes.',
      'Eukaryotic cells are usually ten to one hundred times larger than prokaryotic cells.',
    ],
  ],
  [
    '4.2 Organelles',
    [
      'The nucleus is the organelle that contains the genetic material of the cell and controls its activities.',
      'Mitochondria are organelles that produce ATP through cellular respiration. They are often called the powerhouse of the cell.',
      'Ribosomes are small structures that synthesize proteins by translating messenger RNA.',
      'The endoplasmic reticulum is a network of membranes that transports proteins and lipids. Rough endoplasmic reticulum is studded with ribosomes.',
      'The Golgi apparatus is an organelle that modifies, sorts and packages proteins for secretion.',
    ],
  ],
  [
    '4.3 Plant Cell Structures',
    [
      'Chloroplasts are organelles that capture light energy and convert it into chemical energy during photosynthesis.',
      'The cell wall is a rigid layer outside the plasma membrane that provides support and protection in plant cells.',
      'The central vacuole stores water and helps maintain turgor pressure in plant cells.',
      'Animal cells do not have a cell wall or chloroplasts, but they contain centrioles.',
    ],
  ],
  [
    '4.4 The Plasma Membrane',
    [
      'The plasma membrane is a phospholipid bilayer that separates the inside of the cell from its environment.',
      'The fluid mosaic model describes the membrane as a flexible layer of phospholipids with embedded proteins that can move laterally.',
      'Cholesterol molecules in the membrane help regulate membrane fluidity across temperature changes.',
      'Membrane proteins act as channels, carriers, receptors and enzymes.',
    ],
  ],
  [
    '4.5 Membrane Transport',
    [
      'Diffusion is the net movement of particles from an area of higher concentration to an area of lower concentration.',
      'Osmosis is the diffusion of water across a selectively permeable membrane.',
      'Active transport is the movement of substances against their concentration gradient using energy from ATP.',
      'The sodium-potassium pump moves three sodium ions out of the cell and two potassium ions into the cell for each ATP used.',
      'Endocytosis is the process by which a cell takes in large particles by engulfing them in a vesicle.',
    ],
  ],
  [
    '4.6 Cellular Energy',
    [
      'Cellular respiration is the process that breaks down glucose to release energy stored as ATP.',
      'Glycolysis occurs in the cytoplasm and splits one glucose molecule into two molecules of pyruvate.',
      'The Krebs cycle takes place in the mitochondrial matrix and produces carbon dioxide and electron carriers.',
      'The electron transport chain produces most of the ATP in aerobic respiration.',
      'Fermentation allows cells to produce a small amount of ATP without oxygen.',
    ],
  ],
  [
    '4.7 Review',
    [
      'Key ideas: cells are the basic unit of life, organelles divide the labor of the cell, the plasma membrane controls what enters and leaves, and mitochondria and chloroplasts transform energy.',
      'Remember that osmosis is a special case of diffusion and that active transport always requires energy.',
    ],
  ],
];

const doc = await PDFDocument.create();
const font = await doc.embedFont(StandardFonts.Helvetica);
const bold = await doc.embedFont(StandardFonts.HelveticaBold);
function wrap(text: string, size: number, width: number) {
  const words = text.split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? cur + ' ' + w : w;
    if (font.widthOfTextAtSize(t, size) > width) {
      lines.push(cur);
      cur = w;
    } else cur = t;
  }
  if (cur) lines.push(cur);
  return lines;
}
pages.forEach(([title, paras], i) => {
  const page = doc.addPage([595, 842]);
  page.drawRectangle({ x: 0, y: 792, width: 595, height: 50, color: rgb(0.98, 0.94, 0.86) });
  page.drawText(title, { x: 50, y: 808, size: 18, font: bold, color: rgb(0.2, 0.15, 0.1) });
  let y = 750;
  for (const p of paras) {
    for (const line of wrap(p, 12, 495)) {
      page.drawText(line, { x: 50, y, size: 12, font });
      y -= 17;
    }
    y -= 12;
  }
  page.drawText(`Page ${i + 1}`, { x: 280, y: 30, size: 9, font, color: rgb(0.5, 0.5, 0.5) });
});
fs.writeFileSync(process.argv[2] ?? 'sample.pdf', await doc.save());
console.log('wrote', process.argv[2] ?? 'sample.pdf');
