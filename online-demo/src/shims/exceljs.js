class Workbook { constructor() { this.xlsx = { load: async () => { throw new Error('Excel files can’t be read in the online demo. Save the list as CSV and upload that.'); } }; this.worksheets = []; } }
export default { Workbook };
