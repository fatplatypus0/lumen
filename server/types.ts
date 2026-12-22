export type QType = 'mc' | 'tf' | 'multi' | 'short' | 'recall';

export interface QuestionPayload {
  stem: string;
  /** Attached diagram (denormalised at insert: id + caption travel with the payload). */
  figure?: { id: number; caption: string };
  options?: string[];
  answer?: number | boolean | string; // mc: index, tf: boolean, short: string
  answers?: number[]; // multi
  accept?: string[]; // short: accepted alternatives
  explanation: string;
  option_explanations?: string[];
}

export interface GenQuestion extends QuestionPayload {
  type: QType;
  level: number;
  /** Figure id from the generation prompt's FIGURES list; resolved against the table at store time. */
  figureId?: number;
  concept?: string;
  page?: number;
  quote?: string;
}

export interface GenCard {
  front: string;
  back: string;
  concept?: string;
  page?: number;
  figureId?: number;
}

/** A stored figure as grounding for generation (id, page, caption, OCR'd labels). */
export interface FigureHint {
  id: number;
  page: number;
  caption: string;
  labels?: string | null;
}

export interface GenConcept {
  name: string;
  summary?: string;
  importance?: number;
  page?: number;
}

export interface GenResult {
  concepts: GenConcept[];
  cards: GenCard[];
  questions: GenQuestion[];
}

export interface PageText {
  page_no: number;
  text: string;
}
