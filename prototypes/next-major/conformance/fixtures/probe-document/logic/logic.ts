/**
 * Conformance fixture: the probe document, a root with one probe clause.
 *
 *   Ask     triggers the clause, then writes its own state and notifies,
 *           whatever the clause answered: Committed, with the clause's
 *           writes and notification discarded when it declined.
 *   Refuse  writes, then declines: a Rejection, nothing committed.
 *   Boom    writes and notifies, then throws: a Fault, nothing committed.
 *   Arm     sets a timer a day on; its Tick writes, then declines, which comes back
 *           inside a Committed result that consumes the timer.
 *
 * Fixture logic names its types by $class: it is not a product template,
 * and codegen does not generate factories for it.
 */
import { defineLogic } from '@accordproject/template-engine';
import { addDays } from '../../../src/stdlib/time.js';

const NS = 'org.conformance.probedocument@1.0.0';
const API = 'org.conformance.probe.api@1.0.0';
const type = (fqn: string) => ({ $class: fqn }) as never;
const state = (s: { asked: number; clauseSaid: string[]; ticks: number }) => ({ $class: `${NS}.ProbeDocumentState`, ...s });

export default defineLogic<any>()
  .init((self) => {
    self.setState(state({ asked: 0, clauseSaid: [], ticks: 0 }));
  })
  .on(type(`${NS}.Ask`), (request: { clauseDeclines: boolean }, self) => {
    const answer = self.clauses.probe.trigger({ $class: `${API}.Probe`, decline: request.clauseDeclines });
    const said = String(answer.$class).split('.').pop()!;
    self.setState(state({ ...self.state, asked: self.state.asked + 1, clauseSaid: [...self.state.clauseSaid, said] }));
    self.notify({ $class: `${NS}.AnswerRecorded`, clauseSaid: said });
    return { $class: `${NS}.Asked`, clauseSaid: said };
  })
  .on(type(`${NS}.Refuse`), (_request, self) => {
    self.setState(state({ ...self.state, asked: self.state.asked + 100 }));
    return { $class: `${NS}.DocumentRefused`, reason: 'Refused after writing' };
  })
  .on(type(`${NS}.Boom`), (_request, self) => {
    self.setState(state({ ...self.state, asked: -1 }));
    self.notify({ $class: `${NS}.AnswerRecorded`, clauseSaid: 'boom' });
    throw new Error('boom');
  })
  .on(type(`${NS}.Arm`), (_request, self) => {
    const at = addDays(self.now, 1);
    self.setTimer('tick', at, { $class: `${NS}.Tick` });
    return { $class: `${NS}.Armed`, at };
  })
  .on(type(`${NS}.Tick`), (_request, self) => {
    self.setState(state({ ...self.state, ticks: self.state.ticks + 1 }));
    return { $class: `${NS}.DocumentRefused`, reason: 'A tick declines' };
  });
