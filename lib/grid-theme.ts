import { themeQuartz } from 'ag-grid-community'

/**
 * AG Grid theme matching Airtable's grid view (values measured from a live
 * Airtable base): system font at 13px, white header with medium-weight
 * labels, #dde1e3 cell lines in both directions, 32px rows, blue selection.
 */
export const airtableGridTheme = themeQuartz.withParams({
  fontFamily: '-apple-system, system-ui, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  fontSize: 13,
  foregroundColor: '#1d1f25',
  textColor: '#1d1f25',
  subtleTextColor: '#616670',
  backgroundColor: '#ffffff',
  chromeBackgroundColor: '#ffffff',
  accentColor: '#166ee1',

  borderColor: '#dde1e3',
  wrapperBorder: { color: '#dde1e3' },
  wrapperBorderRadius: 6,
  borderRadius: 3,
  rowBorder: { color: '#dde1e3' },
  columnBorder: { color: '#dde1e3' },

  headerBackgroundColor: '#ffffff',
  headerTextColor: '#1d1f25',
  headerFontWeight: 500,
  headerFontSize: 13,
  headerColumnBorder: { color: '#dde1e3' },
  headerRowBorder: { color: '#d1d1d1' },
  headerCellHoverBackgroundColor: '#f6f8fc',
  headerColumnResizeHandleColor: 'transparent',

  rowHoverColor: '#f6f8fc',
  selectedRowBackgroundColor: 'rgba(196, 236, 255, 0.45)',
  rangeSelectionBorderColor: '#166ee1',
  pinnedRowBorder: { color: '#d1d1d1' },

  cellHorizontalPadding: 8,
})

/** Airtable summary-bar styling for pinned total rows. */
export const SUMMARY_ROW_STYLE = { background: '#f6f8fc', fontWeight: 500 }

export const GRID_ROW_HEIGHT = 32
export const GRID_HEADER_HEIGHT = 32
