const CORPORATE_COVER_LINES = [
  'Please review the Q3 deployment checklist before our 4 PM sync.',
  'I have updated the sprint tickets and aligned the backlog priorities.',
  'Can you confirm the staging endpoint latency metrics from this morning?',
  'The vendor invoice reconciliation has been forwarded to finance.',
  'Let us keep the API contract backward compatible for v2 clients.',
  'I pushed the refactored middleware branch for peer code review.',
  'Quarterly compliance audit notes are saved in the shared workspace.',
  'Hold off on merging the schema migration until QA signs off.',
  'Client onboarding documentation has been revised per legal feedback.',
  'We should schedule a brief retrospective after Friday release.',
  'Database connection pooling thresholds look stable under load testing.',
  'Please attach the updated SLA summary to the stakeholder thread.',
  'I verified the SSL certificate renewal pipeline in production.',
  'Let me know once the CI pipeline clears the integration suite.',
  'The architecture proposal now includes failover routing metrics.',
  'Resource allocation for next sprint is balanced across both squads.',
  'I drafted the executive summary for tomorrow morning standup.',
  'Caching invalidation rules were adjusted to reduce origin hits.',
  'Please double check the environment variables in the release config.',
  'We received sign-off on the revised product roadmap timeline.',
  'Security scan reports zero critical findings on the latest build.',
  'I archived the deprecated webhook handlers in the legacy repo.',
  'Can we finalize the agenda items before the stakeholder call?',
  'Monitoring alerts are calibrated to reduce false-positive paging.',
  'Telemetry logs confirm smooth rollout across all regional nodes.',
  'I shared the benchmark comparison table with the engineering lead.',
  'Documentation updates for the authentication flow are now live.',
  'Let us standardize error payload formatting across microservices.',
  'The procurement request is pending final manager approval.',
  'Unit test coverage crossed ninety percent on the core module.',
];

const CORPORATE_IMAGE_NAMES = [
  'Q3_Architecture_Diagram.png',
  'Sprint_Velocity_Chart.png',
  'Staging_Latency_Report.png',
  'Infrastructure_Topology.png',
  'Release_Signoff_Snapshot.png',
  'Budget_Allocation_Sheet.png',
];

const hashText = (input = '') => {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  }
  return hash;
};

const generateCoverText = (realText = '', seed = '') => {
  const combined = `${realText}::${seed}::${Date.now()}`;
  const index = hashText(combined) % CORPORATE_COVER_LINES.length;
  return CORPORATE_COVER_LINES[index];
};

const generateCoverAttachmentName = (seed = '') => {
  const index = hashText(String(seed)) % CORPORATE_IMAGE_NAMES.length;
  return CORPORATE_IMAGE_NAMES[index];
};

module.exports = {
  CORPORATE_COVER_LINES,
  generateCoverText,
  generateCoverAttachmentName,
};
