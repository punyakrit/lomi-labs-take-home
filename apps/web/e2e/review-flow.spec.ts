import { fileURLToPath } from 'node:url';

import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/**
 * The reviewer's path through the seeded invoice on a stack with the fake LLM: approve three
 * values, correct one, upload version 2, and see exactly the two changed values pending with
 * their previous values. Also checks a gap and runs axe (WCAG 2.1 A and AA) on each screen.
 *
 * SAVE_SCREENSHOTS=1 writes the README screenshots to docs/screenshots/.
 */

const repo = new URL('../../../', import.meta.url);
const fixture = (name: string) => fileURLToPath(new URL(`fixtures/documents/${name}`, repo));
const screenshot = (name: string) => fileURLToPath(new URL(`docs/screenshots/${name}`, repo));
const saveScreenshots = process.env.SAVE_SCREENSHOTS === '1';

const INVOICE = 'Invoice — Meridian Office Supplies';
const REPORT = 'Market report excerpt — Eastport Rental Market, Q3';

async function expectAccessible(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(results.violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);
}

const value = (page: Page, label: string) =>
  page.getByRole('listitem', { name: label, exact: true });

test.describe.configure({ mode: 'serial' });

test('seeded documents finish extracting and the list orders them by attention', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Documents' })).toBeVisible();
  // The list polls while the fake LLM works; every seeded document ends extracted.
  await expect(page.getByText('3 need review.')).toBeVisible({ timeout: 90_000 });
  await expect(page.getByRole('row', { name: new RegExp(INVOICE, 'u') })).toContainText(
    '5 of 5 need review',
  );
  await expectAccessible(page);
});

test('review the invoice, upload version 2, and see exactly the two changed values pending', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('link', { name: INVOICE }).first().click();
  await expect(page.getByRole('heading', { level: 2, name: '5 need review' })).toBeVisible();

  // Selecting a value's quote highlights and scrolls to its passage.
  await value(page, 'Total amount')
    .getByRole('button', { name: /Show the passage in the document/u })
    .click();
  await expect(page.locator('mark.ring-1')).toHaveText('Total Due: $5,230.29');

  for (const label of ['Invoice number', 'Issue date', 'Due date']) {
    await value(page, label).getByRole('button', { name: 'Approve' }).click();
    await expect(value(page, label)).toHaveAttribute('data-attention', 'approved');
  }
  const vendor = value(page, 'Vendor name');
  await vendor.getByRole('button', { name: 'Correct' }).click();
  await vendor.getByLabel('Corrected value').fill('Meridian Office Supplies LLC');
  await vendor.getByLabel(/Note/u).fill('legal name casing');
  await expect(vendor.getByText('Will be saved as')).toContainText('Meridian Office Supplies LLC');
  await vendor.getByRole('button', { name: 'Save correction' }).click();
  await expect(vendor).toHaveAttribute('data-attention', 'corrected');
  await expect(page.getByRole('heading', { level: 2, name: '1 needs review' })).toBeVisible();
  await expectAccessible(page);

  await page.getByRole('button', { name: 'Upload new version' }).click();
  const dialog = page.getByRole('dialog', { name: 'Upload version 2' });
  await dialog.getByLabel('PDF file').setInputFiles(fixture('invoice-001.v2.pdf'));
  await dialog.getByRole('button', { name: 'Upload' }).click();
  await expect(dialog).toBeHidden();

  await expect(
    page.getByRole('heading', { level: 2, name: '2 need review: 2 changed' }),
  ).toBeVisible({
    timeout: 90_000,
  });
  const pending = page.locator('li[data-attention="changed"]');
  await expect(pending).toHaveCount(2);
  await expect(pending.nth(0)).toHaveAttribute('data-field', 'due_date');
  await expect(pending.nth(1)).toHaveAttribute('data-field', 'total_amount');
  await expect(value(page, 'Due date')).toContainText('2025-11-13');
  await expect(value(page, 'Due date')).toContainText('Version 1');
  await expect(value(page, 'Due date')).toContainText('2025-10-14');
  await expect(value(page, 'Due date')).toContainText('Approved');
  await expect(value(page, 'Total amount')).toContainText('6,126.45 USD');
  await expect(value(page, 'Total amount')).toContainText('5,230.29 USD');
  await expect(value(page, 'Total amount')).toContainText('Not reviewed');
  for (const label of ['Invoice number', 'Issue date', 'Vendor name']) {
    await expect(value(page, label)).toHaveAttribute('data-attention', 'carried_over');
  }
  await expect(value(page, 'Vendor name')).toContainText('Meridian Office Supplies LLC');
  await expect(page.getByText('3 carried over from the previous version.')).toBeVisible();
  await expectAccessible(page);
  if (saveScreenshots)
    await page.screenshot({ path: screenshot('detail-after-v2.png'), fullPage: true });

  // Version 1 stays readable, read-only, with its reviews.
  await page.getByRole('link', { name: 'Version 1' }).click();
  await expect(
    page.getByText('Version 1 is read-only history. Version 2 is current.'),
  ).toBeVisible();
  await expect(value(page, 'Due date')).toHaveAttribute('data-attention', 'approved');
  await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);

  await page.goto('/');
  await expect(page.getByRole('row', { name: new RegExp(INVOICE, 'u') })).toContainText(
    '2 of 5 need review',
  );
  if (saveScreenshots) await page.screenshot({ path: screenshot('documents.png'), fullPage: true });
});

test('a gap stays visible with its reason', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: REPORT }).first().click();
  await expect(
    page.getByRole('heading', { level: 2, name: '6 need review, including 1 gap' }),
  ).toBeVisible();
  const gap = value(page, 'Median household income');
  await expect(gap).toHaveAttribute('data-attention', 'gap');
  await expect(gap).toContainText('Not stated in the document');
  await expect(gap.getByRole('button', { name: 'Confirm not stated' })).toBeVisible();
  await expectAccessible(page);
  if (saveScreenshots) await page.screenshot({ path: screenshot('gap.png'), fullPage: true });
});
