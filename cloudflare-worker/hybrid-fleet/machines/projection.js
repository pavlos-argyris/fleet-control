import { invoicePlate } from '../../src/invoice-extraction.js';

export const projectMachineData=data=>({...data,plateKey:invoicePlate(data.name)});
