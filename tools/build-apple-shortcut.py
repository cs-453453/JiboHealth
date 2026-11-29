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


def token_text(*pieces):
    text = ''
    attachments = {}
    for piece in pieces:
        if isinstance(piece, dict):
            attachments['{%d, 1}' % len(text)] = piece
            text += '\uFFFC'
        else:
            text += piece
    return {'WFSerializationType': 'WFTextTokenString',
            'Value': {'string': text, 'attachmentsByRange': attachments}}


def new_id():
    return str(uuid.uuid4()).upper()


samples_id, values_id, sum_id = (new_id() for _ in range(3))
parts_id, url_id, secrets_id, secret_parts_id, mask_id, key_id, masked_id, masked_text_id, tag_id, encoded_id, send_id = (
    new_id() for _ in range(11)
)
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
    action('statistics', UUID=sum_id, Input=attachment(output('Value', values_id)),
           WFStatisticsOperation='Sum'),
    action('text.split', UUID=parts_id, text=token_text({'Type': 'ExtensionInput'}),
           WFTextSeparator='Custom', WFTextCustomSeparator='|'),
    action('getitemfromlist', UUID=url_id, WFInput=attachment(output('Split Text', parts_id)),
           WFItemSpecifier='First Item'),
    action('getitemfromlist', UUID=secrets_id, WFInput=attachment(output('Split Text', parts_id)),
           WFItemSpecifier='Last Item'),
    action('text.split', UUID=secret_parts_id, text=token_text(output('Item from List', secrets_id)),
           WFTextSeparator='Custom', WFTextCustomSeparator=':'),
    action('getitemfromlist', UUID=mask_id, WFInput=attachment(output('Split Text', secret_parts_id)),
           WFItemSpecifier='First Item'),
    action('getitemfromlist', UUID=key_id, WFInput=attachment(output('Split Text', secret_parts_id)),
           WFItemSpecifier='Last Item'),
    action('calculateexpression', UUID=masked_id,
           Input=token_text(output('Sum', sum_id), '+', output('Item from List', mask_id))),
    action('gettext', UUID=masked_text_id, WFTextActionText=token_text(output('Result', masked_id))),
    action('hash', UUID=tag_id, WFHashType='SHA256',
           WFInput=token_text(output('Text', masked_text_id), ':', output('Item from List', key_id))),
    action('urlencode', UUID=encoded_id, WFInput=attachment(output('Text', masked_text_id))),
    action('downloadurl', UUID=send_id, WFHTTPMethod='POST', WFHTTPBodyType='JSON',
           WFURL=token_text(output('Item from List', url_id), '?value=',
                            output('URL Encoded Text', encoded_id), '&tag=', output('Hash', tag_id))),
    action('showresult', Text=attachment(output('Contents of URL', send_id))),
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
    'WFWorkflowInputContentItemClasses': ['WFStringContentItem'],
    'WFWorkflowImportQuestions': [],
}
with open(sys.argv[1], 'wb') as destination:
    plistlib.dump(workflow, destination, fmt=plistlib.FMT_XML)
