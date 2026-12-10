import { registerStudioModule } from '../../studio/registry';
import { CaseSettingsEditor } from './CaseSettingsEditor';

/** Case Workflow's part of the Studio. */
registerStudioModule({
  appCode: 'cw',
  typeSettings: { workflow_case: { titleKey: 'cw.fulfilment.title_section', Editor: CaseSettingsEditor } },
});
