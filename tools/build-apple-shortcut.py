"""Generate the iPhone shortcut source. Sign the output on macOS for distribution."""
import plistlib
import sys
import uuid


def action(name, **parameters):
    return {
        'WFWorkflowActionIdentifier': 'is.workflow.actions.' + name,
        'WFWorkflowActionParameters': parameters,
    }


def output(name, identifier):
    return {'Type': 'ActionOutput', 'OutputName': name, 'OutputUUID': identifier}


def attachment(value):
    return {'WFSerializationType': 'WFTextTokenAttachment', 'Value': value}


samples_id, values_id, sum_id = (str(uuid.uuid4()).upper() for _ in range(3))
filters = [
    {'Bounded': True, 'Operator': 4, 'Property': 'Type', 'Removable': False,
     'Values': {'Enumeration': {'Value': 'Steps', 'WFSerializationType': 'WFStringSubstitutableState'}}},
    {'Bounded': True, 'Operator': 1002, 'Property': 'Start Date', 'Removable': False,
     'Values': {'Number': '7', 'Unit': 16}},
]
actions = [
    action('filter.health.quantity', UUID=samples_id, WFContentItemFilter={
        'WFSerializationType': 'WFContentPredicateTableTemplate',
        'Value': {'WFActionParameterFilterPrefix': 1, 'WFContentPredicateBoundedDate': False,
                  'WFActionParameterFilterTemplates': filters},
    }),
    action('properties.health.quantity', UUID=values_id, WFContentItemPropertyName='Value',
           WFInput=attachment(output('Health Samples', samples_id))),
    action('statistics', UUID=sum_id, WFInput=attachment(output('Value', values_id)),
           WFStatisticsOperation='Sum'),
    action('showresult', Text=attachment(output('Sum', sum_id))),
]
workflow = {
    'WFWorkflowActions': actions,
    'WFWorkflowClientVersion': '2700.0.4',
    'WFWorkflowName': 'JiboHealth Apple Health',
    'WFWorkflowHasOutputFallback': False,
    'WFWorkflowOutputContentItemClasses': [],
    'WFWorkflowMinimumClientVersion': 900,
    'WFWorkflowMinimumClientVersionString': '900',
    'WFWorkflowIcon': {'WFWorkflowIconStartColor': 4282601983, 'WFWorkflowIconGlyphNumber': 59477},
    'WFWorkflowTypes': [],
    'WFWorkflowInputContentItemClasses': [],
    'WFWorkflowImportQuestions': [],
}
with open(sys.argv[1], 'wb') as destination:
    plistlib.dump(workflow, destination, fmt=plistlib.FMT_XML)
