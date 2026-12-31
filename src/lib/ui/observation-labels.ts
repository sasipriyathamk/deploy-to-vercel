export const LABELS=["Building","Expansion observed","Reclaim watch","Reclaim observed","Holding","Cooling","Failed","Unverified"] as const;
export type ObservationLabel=typeof LABELS[number];
