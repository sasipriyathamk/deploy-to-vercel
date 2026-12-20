import type { ResearchAiView } from "./ai-types";
export type ResearchEvidence={
 ai?:ResearchAiView;
 mint:string;symbol:string;image:string|null;enrolledAt:string;referenceAt:string;referenceMc:number|null;referenceConfidence:number|null;referenceSource:string;
 locked:boolean;priceAt:string|null;mc:number|null;peak:number|null;low:number|null;veto:string|null;
 status:string;attemptAt:string|null;fomoAt:string|null;theses:number|null;total:number|null;authors:number|null;newestThesisAt:string|null;
 deepnetsStatus:string|null;deepnetsAt:string|null;deepnetsReports:number;deepnetsApiAt:string|null;deepnetsWalletSupply:number|null;deepnetsSafeLiquidity:boolean|null;deepnetsCaptureState:string|null;deepnetsCaptureAt:string|null;note:string|null;
};
