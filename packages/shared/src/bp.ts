/**
 * Blood pressure bands for Availo's free screening checks, after the ACC/AHA 2017
 * adult categories. A screening reading, never a diagnosis: the wording says what to
 * do next, and the top band says to get help now if there are warning signs.
 */
export type BpBand = "healthy" | "raised" | "above" | "high" | "very_high";

export interface BpResult { band: BpBand; label: string; advice: string; urgent: boolean }

export const BP_LIMITS = { systolic: [60, 260], diastolic: [30, 160], pulse: [30, 220] } as const;

export function bpProblem(systolic: number, diastolic: number, pulse?: number | null): string | null {
  const whole = (n: number) => Number.isInteger(n);
  if (!whole(systolic) || systolic < BP_LIMITS.systolic[0] || systolic > BP_LIMITS.systolic[1]) return "Enter the top number (systolic) from the monitor.";
  if (!whole(diastolic) || diastolic < BP_LIMITS.diastolic[0] || diastolic > BP_LIMITS.diastolic[1]) return "Enter the bottom number (diastolic) from the monitor.";
  if (diastolic >= systolic) return "The top number is always bigger than the bottom one. Check the monitor again.";
  if (pulse != null && (!whole(pulse) || pulse < BP_LIMITS.pulse[0] || pulse > BP_LIMITS.pulse[1])) return "Enter the pulse from the monitor, or leave it empty.";
  return null;
}

export function bpBand(systolic: number, diastolic: number): BpResult {
  if (systolic >= 180 || diastolic >= 120) return {
    band: "very_high", label: "Very high", urgent: true,
    advice: "Rest for five minutes and check again. If it stays this high, or there is chest pain, breathlessness, weakness, numbness or trouble speaking or seeing, call 112 now.",
  };
  if (systolic >= 140 || diastolic >= 90) return {
    band: "high", label: "High", urgent: false,
    advice: "See a doctor, clinic or pharmacist soon, within the next few days, to have it checked properly.",
  };
  if (systolic >= 130 || diastolic >= 80) return {
    band: "above", label: "Above the healthy range", urgent: false,
    advice: "One reading is not a diagnosis. Check again on another day, and talk to a clinic or pharmacist if it stays this high.",
  };
  if (systolic >= 120) return {
    band: "raised", label: "Slightly raised", urgent: false,
    advice: "Worth keeping an eye on. Less salt, more movement and checking again in a few months all help.",
  };
  return { band: "healthy", label: "In the healthy range", urgent: false, advice: "Check again in a year, or sooner if a doctor asks you to." };
}
