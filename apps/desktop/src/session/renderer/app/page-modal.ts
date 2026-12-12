import { observable } from 'mobx';

/**
 * @@@page-modal — the session page is showing a view as a modal (App 市场, an App's page), drawn above the current surface. The shell
 * reads it to lift the session frame above itself while it is open, as Settings is (MainLayout).
 */
export const pageModalOpen = observable.box(false);
