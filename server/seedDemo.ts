/**
 * Demo deck seeding.
 *
 * On a brand-new database (fresh clone, preview sandbox, new deploy) the library would
 * otherwise start completely empty, so there's nothing to practice with. To fix that,
 * `seedDemoDeckIfEmpty` creates one ready-made deck — "Biology — Cells, Mitosis & DNA" —
 * plus a believable study history, and does it only while the database has no decks at all.
 * Delete the demo deck and it stays deleted (as long as any other deck exists); set
 * LUMEN_DISABLE_DEMO_SEED=1 to opt out entirely, or run `npm run seed:demo` to force it.
 *
 * Seeding goes through the real write paths (storeGenerated + submitAnswer) so every stat —
 * concept mastery, streaks, the error log, due counts — is computed exactly as it would be
 * for organic studying. Attempts are then backdated for a lived-in feel.
 */
import { db } from './db.ts';
import { storeGenerated } from './store.ts';
import { submitAnswer, type Response } from './study.ts';
import type { GenQuestion, GenResult } from './types.ts';

export const DEMO_TITLE = 'Biology — Cells, Mitosis & DNA';
export const DEMO_EMOJI = '🧬';

type DemoQuestion = GenQuestion & { key: string };
type HistoryEntry = { key: string; response: Response; daysAgo: number; hour: number; minute: number; timeMs: number };

const CONCEPT_A = 'Cell structure & organelles';
const CONCEPT_B = 'Membranes & transport';
const CONCEPT_C = 'DNA structure & inheritance';
const CONCEPT_D = 'Mitosis & meiosis';

// --------------------------------------------------------------------- source notes
const NOTES_1: string[] = [
  `The cell and its organelles

The plasma (cell) membrane is a selectively permeable barrier: it controls what enters and leaves the cell. Inside, the cytoplasm is a jelly-like substance in which the organelles sit. The nucleus contains the cell's DNA and acts as the control centre.

- Mitochondria are known as the powerhouse of the cell: aerobic respiration there produces ATP, the cell's energy currency.
- Ribosomes are the sites of protein synthesis. Free ribosomes float in the cytoplasm; bound ribosomes sit on the rough endoplasmic reticulum.
- The Golgi apparatus packages, modifies and ships proteins made by the ribosomes.
- Lysosomes contain digestive enzymes; vacuoles store substances.

Plant cells have extra structures that animal cells lack: chloroplasts (site of photosynthesis), a rigid cell wall outside the membrane that supports and protects the cell, and a large permanent vacuole. Animal cells have no cell wall.`,
  `Movement across membranes

Diffusion is the net movement of particles from a region of higher concentration to a region of lower concentration — down the concentration gradient. Oxygen and carbon dioxide cross the membrane this way.

Osmosis is a special case: the diffusion of water across a partially permeable membrane, from a dilute solution to a more concentrated one. A cell in a hypertonic (concentrated) solution loses water by osmosis and shrinks. In a dilute solution water enters and the cell swells. Plant cells are protected from bursting by their cell wall.

Facilitated diffusion uses channel or carrier proteins to help particles cross, but it still moves substances down their gradient and needs no ATP. Active transport moves substances against the gradient and does require ATP.`,
  `Energy and organisation

ATP is the cell's energy currency: it pays for active transport and for building proteins, among other work. Diffusion, osmosis and facilitated diffusion need no ATP because they run downhill along a gradient.

Cells are organised into tissues (groups of similar cells), organs (groups of tissues working together) and organ systems. Specialised cells are adapted to their job: red blood cells carry oxygen and have no nucleus, sperm cells swim to the egg, and root hair cells have a large surface area for absorbing water.

Exam tip: whenever a question describes movement "against the gradient", the answer involves ATP — that rules out diffusion, osmosis and facilitated diffusion at a stroke.`,
];

const NOTES_2: string[] = [
  `DNA structure

DNA is a double helix: two antiparallel strands held together by complementary base pairs. The backbone of each strand is alternating sugar (deoxyribose) and phosphate groups. The bases are adenine (A), thymine (T), cytosine (C) and guanine (G). Base pairing rules: A pairs with T (two hydrogen bonds) and G pairs with C (three hydrogen bonds).

A gene is a section of DNA that codes for a protein. Humans have 46 chromosomes in their body (somatic) cells — 23 pairs — but only 23 in sex cells (gametes). Cells with two sets of chromosomes are diploid; cells with one set are haploid.`,
  `DNA replication and mutation

Before a cell divides it copies its DNA. Helicase unzips the double helix, DNA polymerase builds a new strand alongside each template strand, and ligase seals the gaps. The result is semi-conservative: each new DNA molecule keeps one original strand and one new strand.

A mutation is a change in the base sequence of DNA. Not every mutation changes the phenotype — a change in a base may still code for the same amino acid, or may fall in a non-coding region. Mutations are the raw material of variation, and of evolution over generations.`,
  `Mitosis and meiosis

Mitosis produces two genetically identical diploid daughter cells. Its stages are prophase, metaphase, anaphase (sister chromatids separate and are pulled to opposite poles) and telophase, followed by cytokinesis.

Meiosis is two divisions that produce four genetically varied haploid gametes. Crossing over in prophase I swaps segments between homologous chromosomes, and independent assortment in metaphase I shuffles which homologue goes to each pole — together they guarantee variation. Sister chromatids finally separate in anaphase II.`,
];

// --------------------------------------------------------------------- questions
type Q = DemoQuestion;
const QUESTIONS_1: Q[] = [
  {
    key: 'atp',
    type: 'mc',
    level: 1,
    concept: CONCEPT_A,
    page: 1,
    quote: 'Mitochondria are known as the powerhouse of the cell: aerobic respiration there produces ATP',
    stem: 'Which organelle produces most of the cell’s ATP?',
    options: ['Golgi apparatus', 'Mitochondrion', 'Ribosome', 'Lysosome'],
    answer: 1,
    explanation: 'Mitochondria carry out aerobic respiration, which releases energy that is captured as ATP — the cell’s energy currency.',
    option_explanations: [
      'The Golgi apparatus packages and ships proteins; it does not make ATP.',
      'Correct — aerobic respiration in the mitochondrion produces ATP.',
      'Ribosomes build proteins; they use ATP rather than making it.',
      'Lysosomes digest worn-out cell parts with enzymes.',
    ],
  },
  {
    key: 'membrane-control',
    type: 'mc',
    level: 2,
    concept: CONCEPT_A,
    page: 1,
    quote: 'The plasma (cell) membrane is a selectively permeable barrier: it controls what enters and leaves the cell',
    stem: 'Which structure controls what enters and leaves the cell?',
    options: ['Cell wall', 'Nucleus', 'Cell (plasma) membrane', 'Cytoplasm'],
    answer: 2,
    explanation: 'The plasma membrane is partially (selectively) permeable, so it decides which substances pass in or out.',
    option_explanations: [
      'The cell wall supports and protects; it is not partially permeable.',
      'The nucleus holds DNA and controls cell activities, but it is not the barrier.',
      'Correct — the plasma membrane is selectively permeable.',
      'The cytoplasm is the jelly-like medium the organelles sit in.',
    ],
  },
  {
    key: 'ribosome-tf',
    type: 'tf',
    level: 1,
    concept: CONCEPT_A,
    page: 1,
    quote: 'Ribosomes are the sites of protein synthesis',
    stem: 'Ribosomes are the sites of protein synthesis in the cell.',
    answer: true,
    explanation: 'Ribosomes translate mRNA into protein — free ribosomes in the cytoplasm or bound on the rough endoplasmic reticulum.',
  },
  {
    key: 'osmosis',
    type: 'mc',
    level: 2,
    concept: CONCEPT_B,
    page: 2,
    quote: 'Osmosis is a special case: the diffusion of water across a partially permeable membrane',
    stem: 'Osmosis is the movement of…',
    options: ['Oxygen from the lungs into the blood', 'Water across a partially permeable membrane', 'Glucose against its concentration gradient', 'Ions, using ATP'],
    answer: 1,
    explanation:
      'Osmosis is specifically the diffusion of water across a partially permeable membrane, towards the more concentrated solution. Oxygen diffuses, but that is not osmosis; movement against a gradient needs ATP and is active transport.',
    option_explanations: [
      'That is ordinary diffusion of a gas, not osmosis.',
      'Correct — osmosis is water moving across a partially permeable membrane.',
      'Against the gradient requires active transport, not osmosis.',
      'Using ATP against a gradient is active transport.',
    ],
  },
  {
    key: 'bound-organelles',
    type: 'multi',
    level: 3,
    concept: CONCEPT_A,
    page: 1,
    quote: 'the organelles sit in the cytoplasm',
    stem: 'Which of the following are membrane-bound organelles? Select all that apply.',
    options: ['Nucleus', 'Ribosome', 'Mitochondrion', 'Cytoskeleton'],
    answers: [0, 2],
    explanation: 'Both the nucleus and the mitochondrion are enclosed by membranes. Ribosomes have no membrane, and the cytoskeleton is a protein network — neither is membrane-bound.',
    option_explanations: [
      'Correct — the nucleus is surrounded by a double membrane.',
      'Ribosomes are dense particles with no surrounding membrane.',
      'Correct — mitochondria have a double membrane.',
      'The cytoskeleton is a framework of protein fibres, not a membrane-bound organelle.',
    ],
  },
  {
    key: 'powerhouse-short',
    type: 'short',
    level: 2,
    concept: CONCEPT_A,
    page: 1,
    quote: 'Mitochondria are known as the powerhouse of the cell',
    stem: 'Name the organelle known as the powerhouse of the cell.',
    answer: 'Mitochondrion',
    accept: ['Mitochondria', 'The mitochondrion'],
    explanation: 'Mitochondria are called the powerhouse of the cell because aerobic respiration there produces ATP.',
  },
  {
    key: 'plant-only',
    type: 'mc',
    level: 3,
    concept: CONCEPT_A,
    page: 1,
    quote: 'Plant cells have extra structures that animal cells lack: chloroplasts, a rigid cell wall, and a large permanent vacuole',
    stem: 'Which structure is found in plant cells but not in animal cells?',
    options: ['Mitochondrion', 'Chloroplast', 'Ribosome', 'Golgi apparatus'],
    answer: 1,
    explanation: 'Chloroplasts — the sites of photosynthesis — are unique to plant cells. Mitochondria, ribosomes and Golgi apparatus occur in both cell types.',
    option_explanations: [
      'All eukaryotic cells, animal included, have mitochondria.',
      'Correct — chloroplasts are found in plant cells only.',
      'Ribosomes occur in every living cell.',
      'Animal cells have a Golgi apparatus too.',
    ],
  },
  {
    key: 'wall-tf',
    type: 'tf',
    level: 2,
    concept: CONCEPT_B,
    page: 1,
    quote: 'Animal cells have no cell wall',
    stem: 'The cell wall is present in all cells, including animal cells.',
    answer: false,
    explanation: 'Cell walls occur in plant (and bacterial/fungal) cells, but animal cells have no cell wall — only a plasma membrane.',
  },
  {
    key: 'golgi',
    type: 'mc',
    level: 1,
    concept: CONCEPT_A,
    page: 1,
    quote: 'The Golgi apparatus packages, modifies and ships proteins made by the ribosomes',
    stem: 'Which organelle packages, modifies and ships proteins?',
    options: ['Endoplasmic reticulum', 'Golgi apparatus', 'Vacuole', 'Nucleolus'],
    answer: 1,
    explanation: 'Proteins from the endoplasmic reticulum pass to the Golgi apparatus, which modifies, tags, packages and ships them.',
    option_explanations: [
      'The ER folds and transports proteins, but packaging/shipping is the Golgi’s job.',
      'Correct — the Golgi is the cell’s packing and dispatch department.',
      'Vacuoles store substances, mainly in plant cells.',
      'The nucleolus makes ribosomal RNA.',
    ],
  },
  {
    key: 'atp-multi',
    type: 'multi',
    level: 2,
    concept: CONCEPT_B,
    page: 3,
    quote: 'it pays for active transport and for building proteins… Diffusion, osmosis and facilitated diffusion need no ATP',
    stem: 'Which of these processes require ATP? Select all that apply.',
    options: ['Active transport', 'Simple diffusion', 'Building proteins', 'Osmosis', 'Facilitated diffusion'],
    answers: [0, 2],
    explanation:
      'Active transport moves substances against their gradient and protein synthesis is expensive — both spend ATP. Diffusion, osmosis and facilitated diffusion all run downhill along a gradient and need no ATP.',
    option_explanations: [
      'Correct — moving against the gradient needs ATP.',
      'Simple diffusion runs downhill; no ATP needed.',
      'Correct — synthesising proteins is an ATP-hungry process.',
      'Osmosis is water diffusing downhill; no ATP needed.',
      'Facilitated diffusion uses carrier proteins but still runs downhill — no ATP.',
    ],
  },
  {
    key: 'cytoplasm-short',
    type: 'short',
    level: 1,
    concept: CONCEPT_A,
    page: 1,
    quote: 'the cytoplasm is a jelly-like substance in which the organelles sit',
    stem: 'What is the jelly-like substance filling the cell, in which the organelles sit, called?',
    answer: 'Cytoplasm',
    accept: ['The cytoplasm'],
    explanation: 'The cytoplasm is the jelly-like medium between the membrane and the nucleus.',
  },
  {
    key: 'hypertonic',
    type: 'mc',
    level: 3,
    concept: CONCEPT_B,
    page: 2,
    quote: 'A cell in a hypertonic (concentrated) solution loses water by osmosis and shrinks',
    stem: 'An animal cell is placed in a hypertonic solution. What happens to it?',
    options: ['It swells', 'It shrinks as water leaves by osmosis', 'It stays the same size', 'It bursts'],
    answer: 1,
    explanation: 'The solution outside is more concentrated, so water moves out of the cell by osmosis down its water-potential gradient and the cell shrinks.',
    option_explanations: [
      'Swellingest happens in a dilute (hypotonic) solution.',
      'Correct — water leaves by osmosis and the cell shrinks.',
      'Water will move, so the size changes.',
      'Bursting happens in pure water for cells without a wall — the opposite case.',
    ],
  },
  {
    key: 'facilitated-tf',
    type: 'tf',
    level: 3,
    concept: CONCEPT_B,
    page: 2,
    quote: 'Facilitated diffusion… still moves substances down their gradient and needs no ATP',
    stem: 'Facilitated diffusion uses ATP to move substances against their concentration gradient.',
    answer: false,
    explanation: 'Facilitated diffusion uses channel/carrier proteins but still moves substances down their gradient, so it needs no ATP. Against the gradient is active transport.',
  },
];

const QUESTIONS_2: Q[] = [
  {
    key: 'dna-shape',
    type: 'mc',
    level: 1,
    concept: CONCEPT_C,
    page: 1,
    quote: 'DNA is a double helix: two antiparallel strands held together by complementary base pairs',
    stem: 'What is the shape of a DNA molecule?',
    options: ['Double helix', 'Single strand', 'Triple helix', 'Flat sheet'],
    answer: 0,
    explanation: 'DNA is a double helix — two antiparallel strands twisted around each other and joined by base pairs.',
    option_explanations: [
      'Correct — DNA is a double helix.',
      'Some viruses have single-stranded DNA, but cellular DNA is double-stranded.',
      'Triple helices exist in labs, not in your cells’ genome.',
      'DNA is a twisted ladder, not a flat sheet.',
    ],
  },
  {
    key: 'anaphase',
    type: 'mc',
    level: 2,
    concept: CONCEPT_D,
    page: 3,
    quote: 'anaphase (sister chromatids separate and are pulled to opposite poles)',
    stem: 'In which stage of mitosis do sister chromatids separate?',
    options: ['Prophase', 'Metaphase', 'Anaphase', 'Telophase'],
    answer: 2,
    explanation: 'In anaphase the sister chromatids are pulled apart to opposite poles of the spindle. In metaphase they line up; in prophase the chromosomes condense.',
    option_explanations: [
      'In prophase the chromosomes condense and the nuclear envelope breaks down.',
      'In metaphase the chromosomes line up along the middle.',
      'Correct — anaphase separates the sister chromatids.',
      'Telophase reforms the nuclei around the separated sets.',
    ],
  },
  {
    key: 'meiosis-tf',
    type: 'tf',
    level: 1,
    concept: CONCEPT_D,
    page: 3,
    quote: 'Meiosis is two divisions that produce four genetically varied haploid gametes',
    stem: 'Meiosis produces gametes with half the chromosome number of the parent cell.',
    answer: true,
    explanation: 'Meiosis is a reduction division: the parent cell is diploid, the four gametes are haploid — one set of chromosomes each.',
  },
  {
    key: 'base-pair',
    type: 'mc',
    level: 2,
    concept: CONCEPT_C,
    page: 1,
    quote: 'A pairs with T (two hydrogen bonds) and G pairs with C (three hydrogen bonds)',
    stem: 'In DNA, adenine always pairs with…',
    options: ['Guanine', 'Cytosine', 'Thymine', 'Uracil'],
    answer: 2,
    explanation: 'Base pairing is fixed: adenine with thymine (two hydrogen bonds) and guanine with cytosine (three). Uracil replaces thymine only in RNA.',
    option_explanations: ['Guanine pairs with cytosine, not adenine.', 'Cytosine pairs with guanine.', 'Correct — A–T, held by two hydrogen bonds.', 'Uracil is found in RNA, not DNA.'],
  },
  {
    key: 'meiosis-only',
    type: 'multi',
    level: 3,
    concept: CONCEPT_D,
    page: 3,
    quote: 'Crossing over in prophase I… and independent assortment in metaphase I shuffle which homologue goes to each pole',
    stem: 'Which events happen in meiosis but not in mitosis? Select all that apply.',
    options: ['Crossing over', 'Sister chromatids separate', 'Independent assortment', 'Cytokinesis'],
    answers: [0, 2],
    explanation:
      'Crossing over between homologues and independent assortment of homologues are meiosis-only events — they are what make gametes genetically varied. Sister chromatids also separate in mitosis, and cytokinesis follows both divisions.',
    option_explanations: [
      'Correct — crossing over is unique to prophase I of meiosis.',
      'Sister chromatids separate in mitosis anaphase too.',
      'Correct — homologues assort independently only in meiosis I.',
      'Cytokinesis follows both mitosis and meiosis.',
    ],
  },
  {
    key: 'replication-short',
    type: 'short',
    level: 2,
    concept: CONCEPT_C,
    page: 2,
    quote: 'Before a cell divides it copies its DNA',
    stem: 'Name the process that copies DNA before a cell divides.',
    answer: 'DNA replication',
    accept: ['Replication'],
    explanation: 'DNA replication copies the genome semi-conservatively: each new molecule keeps one template strand and one new strand.',
  },
  {
    key: 'mitosis-identical',
    type: 'mc',
    level: 3,
    concept: CONCEPT_D,
    page: 3,
    quote: 'Mitosis produces two genetically identical diploid daughter cells',
    stem: 'The daughter cells produced by mitosis are…',
    options: ['Genetically identical to the parent cell', 'Haploid', 'Genetically different from each other', 'Triploid'],
    answer: 0,
    explanation: 'Mitosis copies the DNA once and divides once, so both daughter cells are genetically identical diploid copies of the parent.',
    option_explanations: [
      'Correct — mitosis makes identical diploid copies.',
      'Haploid cells come from meiosis, not mitosis.',
      'Variation between daughters is the point of meiosis, not mitosis.',
      'Triploid means three sets — not a normal outcome of either division.',
    ],
  },
  {
    key: 'crossing-over-tf',
    type: 'tf',
    level: 2,
    concept: CONCEPT_D,
    page: 3,
    quote: 'Crossing over in prophase I swaps segments between homologous chromosomes',
    stem: 'Crossing over between homologous chromosomes takes place during prophase I of meiosis.',
    answer: true,
    explanation: 'In prophase I, homologues pair up and swap segments at chiasmata — a key source of genetic variation in gametes.',
  },
  {
    key: 'chromosome-count',
    type: 'mc',
    level: 1,
    concept: CONCEPT_C,
    page: 1,
    quote: 'Humans have 46 chromosomes in their body (somatic) cells — 23 pairs — but only 23 in sex cells (gametes)',
    stem: 'How many chromosomes are in a human body (somatic) cell?',
    options: ['23', '46', '92', '44'],
    answer: 1,
    explanation: 'Human body cells are diploid: 23 pairs, 46 chromosomes in total. Gametes carry just one set — 23.',
    option_explanations: [
      '23 is the haploid number, found in gametes.',
      'Correct — 46 chromosomes in body cells.',
      '92 is the number of chromatids after DNA replication, not chromosomes.',
      '44 is the number of autosomes; with the two sex chromosomes the total is 46.',
    ],
  },
  {
    key: 'diploid-short',
    type: 'short',
    level: 3,
    concept: CONCEPT_C,
    page: 1,
    quote: 'Cells with two sets of chromosomes are diploid; cells with one set are haploid',
    stem: 'What term describes cells that contain two sets of chromosomes?',
    answer: 'Diploid',
    accept: ['Diploid cells'],
    explanation: 'Diploid cells (2n) have two chromosome sets — one from each parent. Gametes are haploid (n), with a single set.',
  },
  {
    key: 'helicase',
    type: 'mc',
    level: 2,
    concept: CONCEPT_C,
    page: 2,
    quote: 'Helicase unzips the double helix, DNA polymerase builds a new strand',
    stem: 'Which enzyme unzips the DNA double helix during replication?',
    options: ['Ligase', 'Helicase', 'DNA polymerase', 'Primase'],
    answer: 1,
    explanation: 'Helicase breaks the hydrogen bonds and unzips the helix; DNA polymerase then builds the new strands and ligase seals the gaps.',
    option_explanations: [
      'Ligase seals nicks in the sugar-phosphate backbone.',
      'Correct — helicase unzips the double helix.',
      'DNA polymerase synthesises the new strand; it does not unzip.',
      'Primase lays down the RNA primer — in eukaryotes, and it does not unzip the helix.',
    ],
  },
  {
    key: 'pyrimidines',
    type: 'multi',
    level: 2,
    concept: CONCEPT_C,
    page: 1,
    quote: 'The bases are adenine (A), thymine (T), cytosine (C) and guanine (G)',
    stem: 'Which of these bases are pyrimidines? Select all that apply.',
    options: ['Adenine', 'Thymine', 'Guanine', 'Cytosine'],
    answers: [1, 3],
    explanation: 'Thymine and cytosine are single-ring pyrimidines. Adenine and guanine are double-ring purines — remember: "Pure Ag" — purines are A and G.',
    option_explanations: ['Adenine is a purine (double ring).', 'Correct — thymine is a pyrimidine.', 'Guanine is a purine (double ring).', 'Correct — cytosine is a pyrimidine.'],
  },
  {
    key: 'mutation-tf',
    type: 'tf',
    level: 3,
    concept: CONCEPT_C,
    page: 2,
    quote: 'Not every mutation changes the phenotype — a change in a base may still code for the same amino acid',
    stem: 'A mutation always changes the organism’s phenotype.',
    answer: false,
    explanation: 'Because the genetic code is degenerate, a base change can leave the amino acid sequence (and so the phenotype) unchanged — silent mutations.',
  },
];

const CARDS_1: GenResult['cards'] = [
  { front: 'Which organelle is known as the powerhouse of the cell?', back: 'The mitochondrion — aerobic respiration there produces ATP.', concept: CONCEPT_A, page: 1 },
  { front: 'What does the cell (plasma) membrane control?', back: 'What enters and leaves the cell. It is selectively (partially) permeable.', concept: CONCEPT_B, page: 1 },
  {
    front: 'Diffusion vs osmosis — what is the difference?',
    back: 'Diffusion: any particles moving down a concentration gradient. Osmosis: water specifically, across a partially permeable membrane.',
    concept: CONCEPT_B,
    page: 2,
  },
  { front: 'Where are proteins made in the cell?', back: 'Ribosomes — free in the cytoplasm, or bound to the rough endoplasmic reticulum.', concept: CONCEPT_A, page: 1 },
  { front: 'What does the Golgi apparatus do?', back: 'Packages, modifies and ships proteins received from the ER.', concept: CONCEPT_A, page: 1 },
  { front: 'What happens to a cell in a hypertonic solution?', back: 'Water leaves by osmosis, so the cell shrinks.', concept: CONCEPT_B, page: 2 },
];

const CARDS_2: GenResult['cards'] = [
  { front: 'What shape is DNA, and what holds the strands together?', back: 'A double helix; complementary base pairs (A–T, G–C) joined by hydrogen bonds.', concept: CONCEPT_C, page: 1 },
  { front: 'State the base pairing rules.', back: 'A–T with two hydrogen bonds; G–C with three hydrogen bonds.', concept: CONCEPT_C, page: 1 },
  { front: 'Mitosis stages, in order?', back: 'Prophase → Metaphase → Anaphase → Telophase (then cytokinesis).', concept: CONCEPT_D, page: 3 },
  { front: 'Meiosis vs mitosis: what do they produce?', back: 'Mitosis: two identical diploid cells. Meiosis: four genetically varied haploid gametes.', concept: CONCEPT_D, page: 3 },
  { front: 'What is crossing over?', back: 'Homologous chromosomes swap matching segments in prophase I of meiosis, increasing genetic variation.', concept: CONCEPT_D, page: 3 },
  { front: 'Human chromosome numbers — body cells vs gametes?', back: '46 in body (diploid) cells; 23 in gametes (haploid).', concept: CONCEPT_C, page: 1 },
];

// --------------------------------------------------------------------- study history
// A believable four days of practice: strong on organelles, shaky on membranes,
// mixed on DNA, learning mitosis. Replayed through submitAnswer, then backdated.
const HISTORY: HistoryEntry[] = [
  { key: 'atp', response: { choice: 1 }, daysAgo: 3, hour: 9, minute: 12, timeMs: 11000 },
  { key: 'ribosome-tf', response: { answer: true }, daysAgo: 3, hour: 9, minute: 14, timeMs: 6000 },
  { key: 'osmosis', response: { choice: 0 }, daysAgo: 3, hour: 9, minute: 20, timeMs: 24000 },
  { key: 'golgi', response: { choice: 1 }, daysAgo: 2, hour: 18, minute: 3, timeMs: 13000 },
  { key: 'hypertonic', response: { choice: 0 }, daysAgo: 2, hour: 18, minute: 9, timeMs: 27000 },
  { key: 'dna-shape', response: { choice: 0 }, daysAgo: 2, hour: 18, minute: 15, timeMs: 9000 },
  { key: 'chromosome-count', response: { choice: 0 }, daysAgo: 2, hour: 18, minute: 19, timeMs: 15000 },
  { key: 'plant-only', response: { choice: 1 }, daysAgo: 1, hour: 7, minute: 42, timeMs: 17000 },
  { key: 'wall-tf', response: { answer: true }, daysAgo: 1, hour: 7, minute: 47, timeMs: 8000 },
  { key: 'atp-multi', response: { choices: [0, 1] }, daysAgo: 1, hour: 7, minute: 55, timeMs: 33000 },
  { key: 'anaphase', response: { choice: 1 }, daysAgo: 1, hour: 8, minute: 2, timeMs: 19000 },
  { key: 'base-pair', response: { choice: 2 }, daysAgo: 1, hour: 8, minute: 7, timeMs: 12000 },
  { key: 'helicase', response: { choice: 1 }, daysAgo: 0, hour: 8, minute: 15, timeMs: 16000 },
  { key: 'mitosis-identical', response: { choice: 0 }, daysAgo: 0, hour: 8, minute: 21, timeMs: 14000 },
  { key: 'meiosis-tf', response: { answer: true }, daysAgo: 0, hour: 8, minute: 25, timeMs: 7000 },
  { key: 'replication-short', response: { answer: 'DNA replication' }, daysAgo: 0, hour: 8, minute: 31, timeMs: 21000 },
  { key: 'crossing-over-tf', response: { answer: true }, daysAgo: 0, hour: 8, minute: 36, timeMs: 10000 },
  { key: 'mutation-tf', response: { answer: true }, daysAgo: 0, hour: 8, minute: 40, timeMs: 18000 },
  { key: 'powerhouse-short', response: { answer: 'Mitochondrion' }, daysAgo: 0, hour: 8, minute: 44, timeMs: 9000 },
  { key: 'cytoplasm-short', response: { answer: 'Cytoplasm' }, daysAgo: 0, hour: 8, minute: 45, timeMs: 8000 },
];

// --------------------------------------------------------------------- helpers
const atUtc = (daysAgo: number, hour: number, minute: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - daysAgo);
  d.setUTCHours(hour, minute, 0, 0);
  return d;
};
const sqliteTs = (d: Date) => d.toISOString().slice(0, 19).replace('T', ' '); // matches datetime('now') format
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

function insertMaterial(deckId: number, name: string, notes: string[]): number {
  const mid = Number(
    db.prepare("INSERT INTO materials(deck_id, kind, name, page_count, study, status, progress, generator) VALUES (?,?,?,?,1,'ready',1,?)").run(deckId, 'text', name, notes.length, 'demo')
      .lastInsertRowid,
  );
  const insPage = db.prepare('INSERT INTO pages(material_id, page_no, text) VALUES (?,?,?)');
  notes.forEach((text, i) => insPage.run(mid, i + 1, text));
  return mid;
}

/** Create the demo deck + history. Returns the deck id, or null if it already exists. */
export async function seedDemoDeck(): Promise<number | null> {
  const existing = db.prepare('SELECT id FROM decks WHERE title = ?').get(DEMO_TITLE) as { id: number } | undefined;
  if (existing) return null;

  const examDate = isoDay(new Date(Date.now() + 12 * 86400000));
  const deckId = Number(db.prepare('INSERT INTO decks(title, emoji, exam_date) VALUES (?,?,?)').run(DEMO_TITLE, DEMO_EMOJI, examDate).lastInsertRowid);

  try {
    const m1 = insertMaterial(deckId, 'Cell Biology — Lecture Notes', NOTES_1);
    const m2 = insertMaterial(deckId, 'Mitosis, Meiosis & DNA — Study Guide', NOTES_2);

    const gen1: GenResult = {
      concepts: [
        { name: CONCEPT_A, summary: 'Organelles and what each one does', importance: 4, page: 1 },
        { name: CONCEPT_B, summary: 'Diffusion, osmosis, active transport — what costs ATP', importance: 5, page: 2 },
      ],
      cards: CARDS_1,
      questions: QUESTIONS_1,
    };
    const gen2: GenResult = {
      concepts: [
        { name: CONCEPT_C, summary: 'Double helix, base pairing, replication, chromosome numbers', importance: 4, page: 1 },
        { name: CONCEPT_D, summary: 'Mitosis vs meiosis, crossing over, daughter cells', importance: 5, page: 3 },
      ],
      cards: CARDS_2,
      questions: QUESTIONS_2,
    };
    storeGenerated(deckId, m1, gen1);
    storeGenerated(deckId, m2, gen2);

    // Vary flashcard scheduling: a few reviewed (due later), the rest new & due now.
    const bump = db.prepare("UPDATE cards SET due = datetime('now', ?), state = 1, reps = ?, stability = ? WHERE deck_id = ? AND front LIKE ?");
    bump.run('+1 day', 2, 3, deckId, '%powerhouse%');
    bump.run('+2 days', 1, 2, deckId, '%base pairing rules%');
    bump.run('+3 days', 1, 2, deckId, '%shape is DNA%');
    db.prepare("UPDATE cards SET due = datetime('now','-1 hour'), state = 2, reps = 3, stability = 6 WHERE deck_id = ? AND front LIKE '%Mitosis stages%'").run(deckId);
    const insReview = db.prepare('INSERT INTO card_reviews(card_id, deck_id, rating, created_at) VALUES (?,?,?,?)');
    const reviewed = db.prepare("SELECT id, front FROM cards WHERE deck_id = ? AND front LIKE '%powerhouse%' OR front LIKE '%base pairing%'").all(deckId) as { id: number; front: string }[];
    for (const c of reviewed) insReview.run(c.id, deckId, 3, sqliteTs(atUtc(1, 8, 0)));

    // Replay the study history through the real submit path, then backdate it.
    const stemToId = new Map<string, number>();
    for (const r of db.prepare("SELECT id, json_extract(payload,'$.stem') AS stem FROM questions WHERE deck_id = ?").all(deckId) as { id: number; stem: string }[]) stemToId.set(r.stem, r.id);
    const keyToStem = new Map([...QUESTIONS_1, ...QUESTIONS_2].map((q) => [q.key, q.stem]));

    const updAttempt = db.prepare('UPDATE attempts SET created_at = ? WHERE id = ?');
    for (const h of HISTORY) {
      const qid = stemToId.get(keyToStem.get(h.key) ?? '');
      if (!qid) throw new Error(`seed: question not found for key ${h.key}`);
      const r = await submitAnswer(qid, { action: 'answer', response: h.response, timeMs: h.timeMs });
      if ('attemptId' in r) updAttempt.run(sqliteTs(atUtc(h.daysAgo, h.hour, h.minute)), r.attemptId);
    }

    // Concept/question timestamps were stamped "now" by submitAnswer — realign them with
    // the backdated attempts so retention maths sees the same timeline as the history.
    db.prepare(
      `UPDATE questions SET
         last_seen = replace((SELECT MAX(created_at) FROM attempts WHERE question_id = questions.id), ' ', 'T') || 'Z',
         last_result = (SELECT correct FROM attempts WHERE question_id = questions.id ORDER BY created_at DESC, id DESC LIMIT 1)
       WHERE deck_id = ?`,
    ).run(deckId);
    db.prepare(
      `UPDATE concepts SET
         last_seen = replace((SELECT MAX(a.created_at) FROM attempts a JOIN questions q ON q.id = a.question_id WHERE q.concept_id = concepts.id), ' ', 'T') || 'Z',
         last_correct = replace((SELECT MAX(a.created_at) FROM attempts a JOIN questions q ON q.id = a.question_id WHERE q.concept_id = concepts.id AND a.correct = 1), ' ', 'T') || 'Z'
       WHERE deck_id = ?`,
    ).run(deckId);

    return deckId;
  } catch (e) {
    db.prepare('DELETE FROM decks WHERE id = ?').run(deckId); // cascade cleans up children
    throw e;
  }
}

/**
 * Startup seeding: only when the library is completely empty and seeding hasn't been
 * disabled. Never throws — a broken demo deck must not take the app down with it.
 */
export async function seedDemoDeckIfEmpty(): Promise<boolean> {
  if (process.env.LUMEN_DISABLE_DEMO_SEED === '1') return false;
  try {
    const n = (db.prepare('SELECT COUNT(*) AS n FROM decks').get() as { n: number }).n;
    if (n > 0) return false;
    const id = await seedDemoDeck();
    if (id) console.log(`[seed] demo deck created (id ${id}) — delete it any time; it only auto-seeds an empty library.`);
    return id !== null;
  } catch (e) {
    console.warn('[seed] demo deck seeding failed:', (e as Error).message);
    return false;
  }
}

// `npm run seed:demo` — force-create the demo deck if it isn't there yet.
if (process.argv[1]?.endsWith('seedDemo.ts')) {
  seedDemoDeck()
    .then((id) => console.log(id ? `Demo deck created (id ${id}).` : 'Demo deck already exists — nothing to do.'))
    .then(() => process.exit(0))
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
