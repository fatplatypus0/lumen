export type QType = 'mc' | 'tf' | 'multi' | 'short' | 'recall';

export interface QuestionPayload {
  stem: string;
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
  concept?: string;
  page?: number;
  quote?: string;
}

export interface GenCard {
  front: string;
  back: string;
  concept?: string;
  page?: number;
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
