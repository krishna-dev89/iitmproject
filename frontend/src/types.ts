export type Block = "A" | "B" | "C" | "D";
export type Role = "RESIDENT" | "MAINTENANCE" | "SUPERVISOR";
export type TicketStatus = "OPEN" | "ASSIGNED" | "RESOLVED" | "CLOSED";
export type IssueType = "DRIPPING_TAP" | "LOW_PRESSURE" | "LEAK" | "OTHER";

export interface UserProfile { role: Role; block?: Block; flatNo?: string; displayName?: string; }
export interface WaterReading { deviceId: string; deviceType: string; block?: Block; flowLpm?: number; levelPercent?: number; timestamp: number; receivedAt?: { toDate: () => Date }; }
export interface DailyBalance { date: string; inflowLiters: number; distributedLiters: number; storedLiters: number; estimatedLossLiters: number; costSavedInr: number; tankerEquivalent: number; tankersAvoided: number; paybackProgressPercent: number; }
export interface Ticket {
  ticketId: string; residentUid: string | null; flatNo: string | null; block: Block | null; issueType: IssueType;
  description: string; status: TicketStatus; priority?: "NORMAL" | "HIGH"; assignedStaff: string | null;
  createdAt?: number; SLA_deadline?: number;
  residentFeedbackRating: number | null; photoPaths: string[];
}