// Shared test fixture: a valid generated idea.
export const idea = (over = {}) => ({
  title: "Offline crop leaf screening assistant", short_description: "A phone tool that helps a farmer check leaf photos without a connection.",
  domain: "Agriculture Technology", subdomain: "Plant health",
  problem: "Farmers in low-connectivity areas cannot get quick feedback on leaf problems, so treatment decisions are delayed.",
  why_it_matters: "Earlier checks can help farmers act before damage spreads across a field.",
  objectives: ["Build a small on-device classifier", "Explain results in simple words", "Test on field photos"],
  proposed_solution: "A phone application that runs a compact model offline, shows its confidence and stores history locally for later review.",
  key_features: ["Offline classification", "Confidence display", "Local history"], target_users: ["Smallholder farmers"],
  technologies: ["Python", "ONNX"], architecture: ["Photo capture", "On-device model", "Result explanation", "Local history"],
  modules: [{ name: "Capture", description: "Takes and stores a photo." }, { name: "Model", description: "Runs the classifier." }, { name: "History", description: "Stores results." }],
  roadmap: [{ phase: "Plan", weeks: 2, tasks: ["Define classes"] }, { phase: "Build", weeks: 8, tasks: ["Train model", "Build app"] }, { phase: "Test", weeks: 3, tasks: ["Field test"] }],
  expected_outcomes: ["A tested prototype"], applications: ["Farm advisory visits"], future_scope: ["More crops"],
  difficulty: "Intermediate", months_min: 3, months_max: 4, budget: "Free / Open Source", budget_note: "", skills: ["Python", "Machine Learning"], evidence_ids: ["P1", "R1", "NOPE"], ...over });
