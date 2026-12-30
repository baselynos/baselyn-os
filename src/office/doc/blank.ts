// An empty Word document, made by the same exporter that saves one.
import { exportDocx } from "./docx-export";
import { newModel } from "./model";
export const blankDocx = (title: string) => exportDocx(newModel(), title);
