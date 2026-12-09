import { registerCaptureProfile } from "../capture-profile";
import { bookElonAnaliseRespostasV1 } from "./book-elon-analise-respostas-v1";
import { bookElonAlgebraLinearV1, bookElonGeometriaAnaliticaV1 } from "./book-elon-alglin-v1";
import { bookElonAnaliseV1 } from "./book-elon-analise-v1";
import { bookElonCursoAnalise2V1, bookElonCursoAnaliseV1 } from "./book-elon-curso-analise-v1";
import { bookElonSolucoesUffV1 } from "./book-elon-solucoes-uff-v1";
import { bookGuidorizziRespostasV1 } from "./book-guidorizzi-respostas-v1";
import { bookGuidorizziV1 } from "./book-guidorizzi-v1";
import { bookBaldorSolucionarioV1 } from "./book-baldor-solucionario-v1";
import { bookBaldorAlgebraV1 } from "./book-baldor-algebra-v1";
import { bookBaldorAlgebraRespuestasV1 } from "./book-baldor-algebra-respuestas-v1";
import { bookBaldorAritmeticaV1 } from "./book-baldor-aritmetica-v1";
import { bookBaldorGeometriaV1 } from "./book-baldor-geometria-v1";
import { bookLarsonSolucionarioV1 } from "./book-larson-solucionario-v1";
import { bookLarsonCalculoV1 } from "./book-larson-calculo-v1";
import { bookLarsonAlglinV1 } from "./book-larson-alglin-v1";
import { bookLarsonAlglinRespuestasV1 } from "./book-larson-alglin-respuestas-v1";
import { bookLarsonCalculoRespuestasV1 } from "./book-larson-calculo-respuestas-v1";
import { bookFmeResolucoesV1 } from "./book-fme-resolucoes-v1";
import { bookFmeV1 } from "./book-fme-v1";
import { bookMorettinEstatisticaRespostasV1 } from "./book-morettin-estatistica-respostas-v1";
import { bookSalsaEstatisticaV1 } from "./book-salsa-estatistica-v1";
import { bookMorettinEstatisticaV1 } from "./book-morettin-estatistica-v1";
import { bookAnpecEstatisticaRespostasV1, bookAnpecEstatisticaV1 } from "./book-anpec-estatistica-v1";
import { bookStewartCalculoV1 } from "./book-stewart-calculo-v1";
import { bookStewartCalculoRespostasV1 } from "./book-stewart-calculo-respostas-v1";
import { bookDevoreEstatisticaRespostasV1 } from "./book-devore-estatistica-respostas-v1";
import { bookDevoreEstatisticaV1 } from "./book-devore-estatistica-v1";
import { bookLarsonEstatisticaRespostasV1 } from "./book-larson-estatistica-respostas-v1";
import { bookLarsonEstatisticaV1 } from "./book-larson-estatistica-v1";
import { bookGujaratiEconometriaV1 } from "./book-gujarati-econometria-v1";
import { bookPinheiroEstatisticaV1 } from "./book-pinheiro-estatistica-v1";
import { bookLangLinearAlgebraV1 } from "./book-lang-linear-algebra-v1";
import { bookStrangRespostasV1 } from "./book-strang-respostas-v1";
import { bookStrangLinearAlgebraV1 } from "./book-strang-linear-algebra-v1";
import { bookMorgadoRespostasV1 } from "./book-morgado-respostas-v1";
import { bookMorgadoSolucoesV1 } from "./book-morgado-solucoes-v1";
import { bookMorgadoV1 } from "./book-morgado-v1";
import { bookRossRespostasV1 } from "./book-ross-respostas-v1";
import { bookRossSolucoesV1 } from "./book-ross-solucoes-v1";
import { bookRossV1 } from "./book-ross-v1";
import { bookSchaumV1 } from "./book-schaum-v1";
import { bookBoldriniRespostasV1 } from "./book-boldrini-respostas-v1";
import { bookBoldriniV1 } from "./book-boldrini-v1";
import { bookSteinbruchRespostasV1 } from "./book-steinbruch-respostas-v1";
import { bookSteinbruchV1 } from "./book-steinbruch-v1";
import { bookSchaumAlglinV1 } from "./book-schaum-alglin-v1";
import { bookAlglinAxlerV1 } from "./book-alglin-axler-v1";
import { bookAlglinFriedbergRespostasV1 } from "./book-alglin-friedberg-respostas-v1";
import { bookAlglinMeyerV1 } from "./book-alglin-meyer-v1";
import { bookAlglinFriedbergV1 } from "./book-alglin-friedberg-v1";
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
registerCaptureProfile(bookElonAnaliseV1);
registerCaptureProfile(bookElonAnaliseRespostasV1);
registerCaptureProfile(bookElonCursoAnaliseV1);
registerCaptureProfile(bookElonCursoAnalise2V1);
registerCaptureProfile(bookElonSolucoesUffV1);
registerCaptureProfile(bookElonAlgebraLinearV1);
registerCaptureProfile(bookElonGeometriaAnaliticaV1);
registerCaptureProfile(bookGuidorizziV1);
registerCaptureProfile(bookGuidorizziRespostasV1);
registerCaptureProfile(bookMorettinEstatisticaV1);
registerCaptureProfile(bookMorettinEstatisticaRespostasV1);
registerCaptureProfile(bookAnpecEstatisticaV1);
registerCaptureProfile(bookAnpecEstatisticaRespostasV1);
registerCaptureProfile(bookSalsaEstatisticaV1);
registerCaptureProfile(bookStewartCalculoV1);
registerCaptureProfile(bookStewartCalculoRespostasV1);
registerCaptureProfile(bookLarsonCalculoV1);
registerCaptureProfile(bookLarsonCalculoRespuestasV1);
registerCaptureProfile(bookLarsonAlglinV1);
registerCaptureProfile(bookLarsonAlglinRespuestasV1);
registerCaptureProfile(bookLarsonEstatisticaV1);
registerCaptureProfile(bookLarsonEstatisticaRespostasV1);
registerCaptureProfile(bookDevoreEstatisticaV1);
registerCaptureProfile(bookDevoreEstatisticaRespostasV1);
registerCaptureProfile(bookPinheiroEstatisticaV1);
registerCaptureProfile(bookGujaratiEconometriaV1);
registerCaptureProfile(bookMorgadoV1);
registerCaptureProfile(bookLangLinearAlgebraV1);
registerCaptureProfile(bookStrangLinearAlgebraV1);
registerCaptureProfile(bookStrangRespostasV1);
registerCaptureProfile(bookMorgadoRespostasV1);
registerCaptureProfile(bookMorgadoSolucoesV1);
registerCaptureProfile(bookRossV1);
registerCaptureProfile(bookBoldriniV1);
registerCaptureProfile(bookBoldriniRespostasV1);
registerCaptureProfile(bookSteinbruchV1);
registerCaptureProfile(bookSteinbruchRespostasV1);
registerCaptureProfile(bookRossRespostasV1);
registerCaptureProfile(bookRossSolucoesV1);
registerCaptureProfile(bookSchaumV1);
registerCaptureProfile(bookSchaumAlglinV1);
registerCaptureProfile(bookAlglinFriedbergV1);
registerCaptureProfile(bookAlglinMeyerV1);
registerCaptureProfile(bookAlglinFriedbergRespostasV1);
registerCaptureProfile(bookAlglinAxlerV1);
registerCaptureProfile(examV1);
registerCaptureProfile(examEnemV1);

export {
  captureProfile,
  registeredCaptureProfiles,
  rankProfiles,
  PROFILE_MISMATCH_MARGIN,
  type RankedProfile,
} from "../capture-profile";
