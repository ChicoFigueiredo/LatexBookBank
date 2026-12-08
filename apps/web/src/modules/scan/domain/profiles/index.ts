import { registerCaptureProfile } from "../capture-profile";
import { bookGuidorizziRespostasV1 } from "./book-guidorizzi-respostas-v1";
import { bookGuidorizziV1 } from "./book-guidorizzi-v1";
import { bookBaldorSolucionarioV1 } from "./book-baldor-solucionario-v1";
import { bookBaldorAlgebraV1 } from "./book-baldor-algebra-v1";
import { bookBaldorAlgebraRespuestasV1 } from "./book-baldor-algebra-respuestas-v1";
import { bookBaldorAritmeticaV1 } from "./book-baldor-aritmetica-v1";
import { bookBaldorGeometriaV1 } from "./book-baldor-geometria-v1";
import { bookLarsonSolucionarioV1 } from "./book-larson-solucionario-v1";
import { bookLarsonCalculoV1 } from "./book-larson-calculo-v1";
import { bookLarsonCalculoRespuestasV1 } from "./book-larson-calculo-respuestas-v1";
import { bookFmeResolucoesV1 } from "./book-fme-resolucoes-v1";
import { bookFmeV1 } from "./book-fme-v1";
import { bookStewartCalculoV1 } from "./book-stewart-calculo-v1";
import { bookStewartCalculoRespostasV1 } from "./book-stewart-calculo-respostas-v1";
import { bookMorgadoRespostasV1 } from "./book-morgado-respostas-v1";
import { bookMorgadoSolucoesV1 } from "./book-morgado-solucoes-v1";
import { bookMorgadoV1 } from "./book-morgado-v1";
import { bookRossRespostasV1 } from "./book-ross-respostas-v1";
import { bookRossSolucoesV1 } from "./book-ross-solucoes-v1";
import { bookRossV1 } from "./book-ross-v1";
import { bookV1 } from "./book-v1";
import { examEnemV1 } from "./exam-enem-v1";
import { examV1 } from "./exam-v1";

/**
 * Os perfis de captura que existem (D46). Registro explícito: acrescentar um perfil é escrever o
 * arquivo e acrescentar uma linha aqui — sem descoberta por pasta, sem reflexão.
 */
registerCaptureProfile(bookV1);
registerCaptureProfile(bookFmeV1);
registerCaptureProfile(bookFmeResolucoesV1);
registerCaptureProfile(bookBaldorSolucionarioV1);
registerCaptureProfile(bookLarsonSolucionarioV1);
registerCaptureProfile(bookBaldorAritmeticaV1);
registerCaptureProfile(bookBaldorAlgebraV1);
registerCaptureProfile(bookBaldorAlgebraRespuestasV1);
registerCaptureProfile(bookBaldorGeometriaV1);
registerCaptureProfile(bookGuidorizziV1);
registerCaptureProfile(bookGuidorizziRespostasV1);
registerCaptureProfile(bookStewartCalculoV1);
registerCaptureProfile(bookStewartCalculoRespostasV1);
registerCaptureProfile(bookLarsonCalculoV1);
registerCaptureProfile(bookLarsonCalculoRespuestasV1);
registerCaptureProfile(bookMorgadoV1);
registerCaptureProfile(bookMorgadoRespostasV1);
registerCaptureProfile(bookMorgadoSolucoesV1);
registerCaptureProfile(bookRossV1);
registerCaptureProfile(bookRossRespostasV1);
registerCaptureProfile(bookRossSolucoesV1);
registerCaptureProfile(examV1);
registerCaptureProfile(examEnemV1);

export {
  captureProfile,
  registeredCaptureProfiles,
  rankProfiles,
  PROFILE_MISMATCH_MARGIN,
  type RankedProfile,
} from "../capture-profile";
