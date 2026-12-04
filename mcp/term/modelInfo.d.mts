export function modelLabel(id: string): string;
export function displayLabel(id: string, catalog?: Array<{ id: string; label?: string }> | null): string;
export function defaultLevel(levels: string[], preferred?: string | null): string | null;
