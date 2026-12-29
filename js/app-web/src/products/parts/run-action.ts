/** A plugin's toolbar action, run by a button of a page of the app. */
import type { ActionContribution, ViewContext } from '@open-scheduler/core';

/** Runs `action`; one that fails is told, as a view's toolbar does. */
export async function runAction(action: ActionContribution<ViewContext>, ctx: ViewContext): Promise<void> {
  try {
    await action.run(ctx);
  } catch (error) {
    console.error(error);
    ctx.toast(ctx.t('unknown'), 'error');
  }
}
